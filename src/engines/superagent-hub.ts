/**
 * SuperAgentHub: Cross-workflow Attention Queue, Single-Executor Twin Graph
 * persistence, Workspace Memory feed, and DeepSeek Super-Agent Trust Ladder rules.
 *
 * Philosophy:
 * - Take as little human attention as possible; healthy state takes zero space.
 * - Track 3-4+ parallel software workflows & sub-threads in one unified hub.
 * - Persist fine-grained Single-Executor Twin Checkpoint Graphs with rollback
 *   history and Ghost revisions across restarts.
 */

import type {DatabaseSync} from 'node:sqlite';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {
  advanceTwinCheckpoint,
  buildSingleExecutorTwinGraph,
  restoreTwinActions,
  rollbackTwinCheckpoint,
  toggleTwinPhaseCollapsed,
} from '../core/twin-checkpoint-engine.ts';
import {ForgeError} from '../shared/errors.ts';
import type {
  ParallelWorkflowSummary,
  ProactiveRuleRecord,
  ProactiveTrustMode,
  SuperAgentAttentionItem,
  SuperAgentOverviewPayload,
  TwinWorkflowGraph,
  WorkspaceMemoryItem,
} from '../shared/twin-checkpoint-types.ts';
import type {MasterSession} from '../shared/v4-types.ts';
import type {ForgeStore} from '../store/database.ts';
import type {MasterAgentEngine} from './master-agent.ts';
import {DEMO_WORKSPACES_DIR} from './workspace-project-summary.ts';
import {listOpenFormalDecisions} from './formal-decisions.ts';

function basenameShort(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

const DEFAULT_RULES_ZH: readonly ProactiveRuleRecord[] = [
  {
    id: 'rule-pr-review',
    name: 'PR 变更风险预审',
    sourceKind: 'github_pr',
    triggerExpr: 'pull_request.opened || pull_request.synchronize',
    trustMode: 'observe',
    actionSummary: '扫描爆破半径与契约冲突，仅在存在高风险项时提醒人工确认',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
  {
    id: 'rule-ci-triage',
    name: 'CI 失败自动归因与断点修复',
    sourceKind: 'ci_gate',
    triggerExpr: 'check_suite.failed on active workflow branch',
    trustMode: 'auto',
    actionSummary: '自动读取失败日志并回滚至最近健康检查点，静默修复后复跑门禁',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
  {
    id: 'rule-spec-drift',
    name: '冻结 Spec 越界守卫',
    sourceKind: 'spec_drift',
    triggerExpr: 'diff.fileScope outside frozen SpecIR.allowedPaths',
    trustMode: 'observe',
    actionSummary: '拦截超出文件作用域的静默改动，生成单题决策卡等待拍板',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
  {
    id: 'rule-context-compact',
    name: '长上下文自动压缩巡检',
    sourceKind: 'schedule',
    triggerExpr: 'every 15m when worker.contextBudgetPct >= 65%',
    trustMode: 'auto',
    actionSummary:
      '在检查点边界自动固化摘要并重置单一 Worker 上下文，防止长程漂移',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
];

const DEFAULT_RULES_EN: readonly ProactiveRuleRecord[] = [
  {
    id: 'rule-pr-review',
    name: 'PR Blast-Radius Pre-Review',
    sourceKind: 'github_pr',
    triggerExpr: 'pull_request.opened || pull_request.synchronize',
    trustMode: 'observe',
    actionSummary:
      'Analyze contract impact and surface a concise decision only when risk is high',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
  {
    id: 'rule-ci-triage',
    name: 'CI Failure Auto-Triage & Checkpoint Fix',
    sourceKind: 'ci_gate',
    triggerExpr: 'check_suite.failed on active workflow branch',
    trustMode: 'auto',
    actionSummary:
      'Inspect logs, rewind single worker to last healthy checkpoint, fix and re-verify',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
  {
    id: 'rule-spec-drift',
    name: 'Frozen Spec Scope Guard',
    sourceKind: 'spec_drift',
    triggerExpr: 'diff.fileScope outside frozen SpecIR.allowedPaths',
    trustMode: 'observe',
    actionSummary:
      'Block silent edits outside frozen Spec fileScope and raise one structured question',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
  {
    id: 'rule-context-compact',
    name: 'Long-Context Compaction Watch',
    sourceKind: 'schedule',
    triggerExpr: 'every 15m when worker.contextBudgetPct >= 65%',
    trustMode: 'auto',
    actionSummary:
      'Seal checkpoint digest and compact single-worker working memory to prevent drift',
    lastTriggeredAt: null,
    hitCount24h: 0,
  },
];

export class SuperAgentHub {
  private readonly db: DatabaseSync;
  private readonly master: MasterAgentEngine;
  private readonly store: ForgeStore;
  private readonly demoRoot: string;

  constructor(store: ForgeStore, master: MasterAgentEngine, dataDir: string) {
    this.db = store.db;
    this.store = store;
    this.master = master;
    this.demoRoot = resolve(join(dataDir, DEMO_WORKSPACES_DIR));
    this.ensureTables();
  }

  private ensureTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS v4_twin_graphs (
        session_id TEXT PRIMARY KEY REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
        graph_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS v4_proactive_rules (
        rule_id TEXT PRIMARY KEY,
        trust_mode TEXT NOT NULL CHECK(trust_mode IN ('off','observe','auto')),
        hit_count_24h INTEGER NOT NULL DEFAULT 0,
        last_triggered_at TEXT,
        updated_at TEXT NOT NULL
      );
    `);
  }

  private isDemo(session: MasterSession): boolean {
    return (
      Boolean(session.workspacePath) &&
      relative(this.demoRoot, dirname(resolve(session.workspacePath))) === '' &&
      /^sdlc-v4-demo-[0-9a-f]{6}$/.test(basenameShort(session.workspacePath))
    );
  }

  listProjectSessions(includeDemo = false): MasterSession[] {
    const repositories = new Map(
      this.store.listRepositories().map(repo => [repo.id, repo]),
    );
    return this.master
      .listSessions()
      .filter(
        session =>
          Boolean(session.workspacePath) &&
          repositories.get(session.repoId)?.hubId === session.hubId &&
          (includeDemo || !this.isDemo(session)),
      );
  }

  getTwinGraph(
    sessionId: string,
    language: 'en' | 'zh-CN' = 'zh-CN',
  ): TwinWorkflowGraph {
    const row = this.db
      .prepare('SELECT graph_json FROM v4_twin_graphs WHERE session_id = ?')
      .get(sessionId) as {graph_json: string} | undefined;
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const project =
      Boolean(session.workspacePath) &&
      this.store.getRepository(session.repoId)?.hubId === session.hubId;
    const source = project && this.isDemo(session) ? 'demo' : 'project';
    const activePlan =
      project && session.activePlanId
        ? this.store.v4.getTaskPlan(session.activePlanId)
        : null;
    const plan = project
      ? activePlan?.sessionId === sessionId
        ? activePlan
        : this.store.v4.getLatestTaskPlanForSession(sessionId)
      : null;
    const candidateRoot = plan?.verifiedCandidate?.repositoryRoot;
    const fromCandidate =
      candidateRoot && isAbsolute(candidateRoot)
        ? relative(candidateRoot, session.workspacePath)
        : null;
    const verifiedRepositoryRoot =
      fromCandidate !== null &&
      !isAbsolute(fromCandidate) &&
      fromCandidate !== '..' &&
      !fromCandidate.startsWith(`..${sep}`)
        ? candidateRoot
        : undefined;
    const coordinator = this.master.gateway
      .listAgents()
      .find(a => a.id === 'agent-coordinator');
    const graph = buildSingleExecutorTwinGraph({
      sessionId,
      title: session.title,
      specIR: source === 'demo' ? this.store.v4.getSpecIR(sessionId) : null,
      plan,
      source,
      verifiedRepositoryRoot,
      snapshots:
        plan && source === 'project'
          ? this.store.v4.listTurnDiffSnapshots(sessionId)
          : [],
      nowIso: plan?.updatedAt ?? session.updatedAt,
      executorKernel: coordinator?.harnessId ?? 'pi',
      executorModelLabel:
        coordinator?.resolvedModelLabel || 'Single Persistent Worker',
      language,
    });
    if (row && project) {
      try {
        const saved = JSON.parse(row.graph_json) as TwinWorkflowGraph;
        if (
          Array.isArray(saved.nodes) &&
          Array.isArray(saved.edges) &&
          Array.isArray(saved.rollbackHistory)
        ) {
          return restoreTwinActions(graph, saved);
        }
      } catch {
        // A damaged cache cannot override persisted execution evidence.
      }
    }
    return graph;
  }

  private saveTwinGraph(graph: TwinWorkflowGraph): void {
    this.db
      .prepare(
        `INSERT INTO v4_twin_graphs (session_id, graph_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           graph_json = excluded.graph_json,
           updated_at = excluded.updated_at`,
      )
      .run(graph.sessionId, JSON.stringify(graph), graph.updatedAt);
  }

  advanceTwinGraph(
    sessionId: string,
    opts?: {readonly note?: string; readonly language?: 'en' | 'zh-CN'},
  ): TwinWorkflowGraph {
    const current = this.getTwinGraph(sessionId, opts?.language);
    const next = advanceTwinCheckpoint(current, {note: opts?.note});
    if (current === next && current.source === 'project') {
      throw new ForgeError(
        'CONFLICT',
        'No checkpoint is ready for manual confirmation.',
        409,
      );
    }
    this.saveTwinGraph(next);
    return next;
  }

  rollbackTwinGraph(
    sessionId: string,
    targetNodeId: string,
    reason: string,
    language: 'en' | 'zh-CN' = 'zh-CN',
  ): TwinWorkflowGraph {
    const current = this.getTwinGraph(sessionId, language);
    const rewound = rollbackTwinCheckpoint(current, targetNodeId, reason);
    this.saveTwinGraph(rewound);
    return rewound;
  }

  togglePhase(
    sessionId: string,
    phaseId: string,
    language: 'en' | 'zh-CN' = 'zh-CN',
  ): TwinWorkflowGraph {
    const current = this.getTwinGraph(sessionId, language);
    if (
      !current.nodes.some(node => node.id === phaseId && node.kind === 'phase')
    ) {
      throw new ForgeError('NOT_FOUND', 'Checkpoint phase not found.', 404);
    }
    const next = toggleTwinPhaseCollapsed(current, phaseId);
    this.saveTwinGraph(next);
    return next;
  }

  listProactiveRules(
    language: 'en' | 'zh-CN' = 'zh-CN',
  ): ProactiveRuleRecord[] {
    const defaults = language === 'en' ? DEFAULT_RULES_EN : DEFAULT_RULES_ZH;
    const rows = this.db
      .prepare(
        'SELECT rule_id, trust_mode, hit_count_24h, last_triggered_at FROM v4_proactive_rules',
      )
      .all() as {
      rule_id: string;
      trust_mode: ProactiveTrustMode;
      hit_count_24h: number;
      last_triggered_at: string | null;
    }[];
    const overrideMap = new Map(rows.map(r => [r.rule_id, r]));

    return defaults.map(rule => {
      const ov = overrideMap.get(rule.id);
      if (!ov) return rule;
      return {
        ...rule,
        trustMode: ov.trust_mode,
        hitCount24h: ov.last_triggered_at ? ov.hit_count_24h : 0,
        lastTriggeredAt: ov.last_triggered_at,
      };
    });
  }

  updateProactiveRuleTrust(
    ruleId: string,
    trustMode: ProactiveTrustMode,
    language: 'en' | 'zh-CN' = 'zh-CN',
  ): ProactiveRuleRecord[] {
    const now = new Date().toISOString();
    const existing = this.listProactiveRules(language).find(
      r => r.id === ruleId,
    );
    const hitCount = existing?.hitCount24h ?? 0;
    this.db
      .prepare(
        `INSERT INTO v4_proactive_rules (rule_id, trust_mode, hit_count_24h, last_triggered_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(rule_id) DO UPDATE SET
           trust_mode = excluded.trust_mode,
           updated_at = excluded.updated_at`,
      )
      .run(ruleId, trustMode, hitCount, existing?.lastTriggeredAt ?? null, now);
    return this.listProactiveRules(language);
  }

  async seedParallelWorkflows(
    language: 'en' | 'zh-CN' = 'zh-CN',
  ): Promise<SuperAgentOverviewPayload> {
    const existing = this.master.listSessions();
    const isEn = language === 'en';
    if (existing.length === 0) {
      await this.master.createDemoRun({mode: 'team', language});
    }
    const currentCount = this.listProjectSessions(true).filter(session =>
      this.isDemo(session),
    ).length;
    const seedSpecs = [
      {
        title: isEn
          ? 'Realtime Billing Ledger & Reconciliation'
          : '实时计费总账与对账流水线',
        goal: isEn
          ? 'Design idempotent double-entry ledger checkpoints with Stripe webhook reconciliation.'
          : '设计幂等复式记账引擎与 Stripe 回调自动对账流水线，保证账实零偏差。',
        threads: [
          {
            title: isEn ? 'Ledger Schema & Invariants' : '总账表结构与幂等约束',
            goal: 'Freeze double-entry schema and unique idempotency keys',
            phaseId: 'architecture' as const,
            fileScope: ['src/billing/schema/**'],
            colorToken: 'mist' as const,
            requiresHumanGate: false,
          },
          {
            title: isEn ? 'Stripe Webhook Reconciler' : 'Stripe 回调对账器',
            goal: 'Verify signature validation and late-arrival settlement policy',
            phaseId: 'implementation' as const,
            fileScope: ['src/billing/reconcile/**'],
            colorToken: 'sand' as const,
            requiresHumanGate: true,
            humanGatePrompt: isEn
              ? 'Late settlement (>48h) auto-posts an adjustment journal vs pauses payout for manual review?'
              : '超过 48 小时的延迟结算流水，自动记入调整分录还是挂起待财务人工确认？',
          },
        ],
      },
      {
        title: isEn
          ? 'Multi-Tenant Auth & RBAC Policy Engine'
          : '多租户鉴权与 RBAC 策略引擎',
        goal: isEn
          ? 'Roll out scoped API tokens, key rotation checkpoints, and fail-closed middleware.'
          : '落地租户级 API Token、密钥轮换检查点与默认拒绝鉴权中间件。',
        threads: [
          {
            title: isEn ? 'Token Rotation Worker' : '密钥轮换与撤销链路',
            goal: 'Implement zero-downtime dual-key rotation window',
            phaseId: 'implementation' as const,
            fileScope: ['src/auth/tokens/**'],
            colorToken: 'lavender' as const,
            requiresHumanGate: false,
          },
        ],
      },
    ];

    let needed = Math.max(0, 3 - currentCount);
    for (const seed of seedSpecs) {
      if (needed <= 0) break;
      const detail = await this.master.createDemoRun({mode: 'team', language});
      this.master.updateSessionMeta(detail.session.id, {title: seed.title});
      await this.master.swarm.dispatchParallelThreads(
        detail.session.id,
        seed.threads,
        {isEn, allowCli: false},
      );
      this.saveTwinGraph(this.getTwinGraph(detail.session.id, language));
      needed -= 1;
    }

    return this.getOverview(language);
  }

  getOverview(language: 'en' | 'zh-CN' = 'zh-CN'): SuperAgentOverviewPayload {
    const isEn = language === 'en';
    const sessions = this.listProjectSessions(true);
    const needsYou: SuperAgentAttentionItem[] = [];
    const workflows: ParallelWorkflowSummary[] = [];
    const memoryItems: WorkspaceMemoryItem[] = [];

    let totalSubThreads = 0;
    let totalPassedCheckpoints = 0;
    let totalRollbacks = 0;
    const formalDecisions = listOpenFormalDecisions(
      this.db,
      sessions.map(session => session.id),
    );

    for (const session of sessions) {
      const twin = this.getTwinGraph(session.id, language);
      const workflowTitle =
        twin.source === 'demo'
          ? `${isEn ? 'Demo' : '演示'} · ${session.title}`
          : session.title;
      const swarm = this.master.swarm.getSnapshot(session.id);
      const approvals = this.master.commands.registry.listApprovals(
        session.id,
        'pending',
      );

      let sessionNeeds = 0;
      for (const fact of formalDecisions.filter(
        item => item.sessionId === session.id,
      )) {
        const decision = this.master.commands.getDecision(session.id, fact.id);
        if (!decision) continue;
        const packet = this.master.commands.getPacket(
          session.id,
          decision.packetId,
        );
        sessionNeeds += 1;
        needsYou.push({
          id: `att:decision:${decision.id}`,
          sessionId: session.id,
          workflowTitle,
          decision,
          stage: 'person_answer',
          impact: decision.reversibility,
          title: packet?.title ?? (isEn ? 'Formal decision' : '正式待决事项'),
          question: decision.question,
          options: decision.options.map(option => ({
            id: option.id,
            label: option.label,
          })),
          recommendedOptionId: decision.recommendedOptionId,
          sourceLabel: isEn ? 'Spec freeze decision' : '规格冻结待决定',
          createdAt: decision.updatedAt,
        });
      }

      for (const th of swarm.threads) {
        if (th.status === 'awaiting_human') {
          sessionNeeds += 1;
          needsYou.push({
            id: `att:thread:${th.threadId}`,
            sessionId: session.id,
            workflowTitle,
            threadId: th.threadId,
            stage: 'person_answer',
            impact: 'one_way_door',
            title: th.title,
            question:
              th.humanGatePrompt ||
              (isEn
                ? `Sub-thread "${th.title}" paused for confirmation before proceeding.`
                : `子线程「${th.title}」正在等待你的决策确认后继续执行。`),
            options: [
              {
                id: 'approve',
                label: isEn ? 'Approve & Continue' : '同意放行',
                tone: 'primary',
              },
              {
                id: 'reject',
                label: isEn ? 'Hold / Revise' : '暂缓并修订',
                tone: 'danger',
              },
            ],
            recommendedOptionId: 'approve',
            sourceLabel: isEn ? 'Sub-thread Gate' : '并行子线程门禁',
            createdAt: th.updatedAt,
          });
        }
      }

      for (const appr of approvals) {
        if (appr.status !== 'pending') continue;
        sessionNeeds += 1;
        needsYou.push({
          id: `att:approval:${appr.approvalId}`,
          sessionId: session.id,
          workflowTitle,
          approvalId: appr.approvalId,
          stage: 'person_answer',
          impact: 'one_way_door',
          title: appr.commandId,
          question:
            appr.summary ||
            (isEn
              ? `Confirm high-impact command "${appr.commandId}".`
              : `确认执行高影响指令「${appr.commandId}」。`),
          options: [
            {
              id: 'approve',
              label: isEn ? 'Allow Once' : '单次批准',
              tone: 'primary',
            },
            {
              id: 'reject',
              label: isEn ? 'Deny' : '拒绝执行',
              tone: 'danger',
            },
          ],
          recommendedOptionId: 'approve',
          sourceLabel: isEn ? 'Command Policy' : '高危指令审批',
          createdAt: appr.createdAt,
        });
      }

      for (const node of twin.source === 'demo' ? twin.nodes : []) {
        if (node.status === 'awaiting_human' || node.status === 'failed') {
          sessionNeeds += 1;
          needsYou.push({
            id: `att:twin:${session.id}:${node.id}`,
            sessionId: session.id,
            workflowTitle,
            nodeId: node.id,
            stage:
              node.status === 'failed' ? 'person_blocked' : 'person_review',
            impact: 'one_way_door',
            title: `${node.code} · ${node.title}`,
            question:
              node.status === 'failed'
                ? isEn
                  ? `Checkpoint ${node.code} failed verification. Roll back single worker to previous checkpoint?`
                  : `检查点 ${node.code} 验证失败，是否将单一 Worker 回退至上一健康检查点？`
                : isEn
                  ? `All phases passed. Approve ${node.code} to seal and archive this workflow?`
                  : `前置阶段已全部通过，是否批准 ${node.code} 并归档交付？`,
            options: [
              {
                id: 'approve',
                label: isEn ? 'Advance Checkpoint' : '通过并推进',
                tone: 'primary',
              },
              {
                id: 'rollback',
                label: isEn ? 'Rollback to CP-1' : '回退检查点',
                tone: 'danger',
              },
            ],
            recommendedOptionId:
              node.status === 'failed' ? 'rollback' : 'approve',
            sourceLabel: isEn ? 'Twin Checkpoint' : '双生图检查点',
            createdAt: node.updatedAt,
          });
        }
      }

      if (twin.source === 'project') {
        totalSubThreads += swarm.threads.length;
        totalPassedCheckpoints += twin.passedCheckpoints;
        totalRollbacks += twin.rollbackHistory.length;
      }

      workflows.push({
        sessionId: session.id,
        title: session.title,
        stage: session.stage,
        workspaceLabel: basenameShort(session.workspacePath),
        executorLabel: twin.executor.modelLabel,
        totalCheckpoints: twin.totalCheckpoints,
        passedCheckpoints: twin.passedCheckpoints,
        contextStabilityScore: twin.contextStabilityScore,
        activeThreadCount: swarm.threads.length,
        needsYouCount: sessionNeeds,
        threads: swarm.threads.map(th => ({
          threadId: th.threadId,
          rootPostId: th.rootPostId,
          title: th.title,
          status: th.status,
          colorToken: th.colorToken,
          activeAgentId: th.activeAgentId,
          summary: th.summary,
        })),
        updatedAt: session.updatedAt,
        source: twin.source,
      });

      // Promote key checkpoints, rollbacks & consensus decisions into Workspace Memory
      if (twin.source === 'demo') continue;
      for (const rb of twin.rollbackHistory.slice(-2)) {
        memoryItems.push({
          id: `mem:rb:${rb.id}`,
          sessionId: session.id,
          workflowTitle: session.title,
          agentRole: 'worker',
          kind: 'checkpoint',
          title: isEn
            ? `Checkpoint Rollback (rev ${rb.restoredRevision})`
            : `检查点回退 (rev ${rb.restoredRevision})`,
          summary: rb.reason,
          createdAt: rb.createdAt,
        });
      }

      const sealedCps = twin.nodes
        .filter(n => n.kind === 'checkpoint' && n.status === 'passed')
        .slice(-2);
      for (const cp of sealedCps) {
        memoryItems.push({
          id: `mem:cp:${cp.id}`,
          sessionId: session.id,
          workflowTitle: session.title,
          agentRole: 'pm',
          kind: 'checkpoint',
          title: `${cp.code} · ${cp.title}`,
          summary: cp.contextDigest,
          createdAt: cp.updatedAt,
        });
      }

      for (const entry of this.store.v4
        .listConsensusLog(session.id)
        .slice(-2)) {
        let summaryText = entry.payloadJson.slice(0, 140);
        try {
          const parsed = JSON.parse(entry.payloadJson) as Record<
            string,
            unknown
          >;
          if (typeof parsed['summary'] === 'string') {
            summaryText = parsed['summary'];
          } else if (typeof parsed['text'] === 'string') {
            summaryText = parsed['text'];
          }
        } catch {
          // keep slice fallback
        }
        memoryItems.push({
          id: `mem:cons:${entry.id}`,
          sessionId: session.id,
          workflowTitle: session.title,
          agentRole:
            entry.authorKind === 'critic_agent'
              ? 'qa'
              : entry.authorKind === 'master_agent'
                ? 'master'
                : 'architect',
          kind: 'decision',
          title: `[${entry.entryType.toUpperCase()}] #${entry.logSeq}`,
          summary: summaryText,
          createdAt: entry.createdAt,
        });
      }
    }

    const sortedMemory = memoryItems
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 24);
    const projects = workflows.filter(
      workflow => workflow.source === 'project',
    );

    return {
      needsYou,
      workflows,
      memoryItems: sortedMemory,
      proactiveRules: this.listProactiveRules(language),
      stats24h: {
        activeWorkflows: projects.filter(
          workflow => workflow.stage !== 'delivered',
        ).length,
        activeSubThreads: totalSubThreads,
        checkpointsPassed: totalPassedCheckpoints,
        rollbacks: totalRollbacks,
        healthyExecutors: 0,
        totalNeedsYou: projects.reduce(
          (count, workflow) => count + workflow.needsYouCount,
          0,
        ),
      },
      generatedAt: new Date().toISOString(),
    };
  }
}
