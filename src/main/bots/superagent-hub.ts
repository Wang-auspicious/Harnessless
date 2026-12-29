/**
 * Live attention & workflow overview aggregator.
 * Computes pending decisions, approvals, unified threads, and read-only chief
 * thread checkpoints directly from authoritative stores without duplicate
 * TwinGraph or proactive-rule tables.
 */

import type {DatabaseSync} from 'node:sqlite';
import type {
  ParallelWorkflowSummary,
  SuperAgentAttentionItem,
  SuperAgentOverviewPayload,
  TwinWorkflowGraph,
  WorkspaceMemoryItem,
} from '../../shared/twin-checkpoint-types.ts';
import type {MasterSession} from '../../shared/v4-types.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {MasterAgentEngine} from './master-agent.ts';
import {projectChiefTwinGraph} from './chief-thread-tools.ts';
import {listOpenFormalDecisions} from '../orchestration/formal-decisions.ts';
import {listUnifiedThreads} from './thread-projection.ts';

function basenameShort(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function emptyTwinGraph(
  sessionId: string,
  title: string,
  modelLabel = 'Native CLI',
): TwinWorkflowGraph {
  const now = new Date().toISOString();
  return {
    graphId: `twin-${sessionId}`,
    sessionId,
    title,
    executionModel: 'single-executor-checkpoints',
    plannerRole: 'pm-agent',
    source: 'project',
    revision: 1,
    activeNodeId: null,
    totalCheckpoints: 0,
    passedCheckpoints: 0,
    contextStabilityScore: 100,
    executor: {
      executorId: `exec-${sessionId}`,
      displayName: 'Harnessless Coordinator',
      kernelId: 'pi',
      modelLabel,
      contextBudgetPct: 0,
      maxContextTokens: 200_000,
      compactionCount: 0,
      status: 'idle',
    },
    nodes: [],
    edges: [],
    rollbackHistory: [],
    updatedAt: now,
  };
}

export class SuperAgentHub {
  private readonly db: DatabaseSync;
  private readonly master: MasterAgentEngine;
  private readonly store: ForgeStore;

  constructor(store: ForgeStore, master: MasterAgentEngine) {
    this.db = store.db;
    this.store = store;
    this.master = master;
  }

  listProjectSessions(): MasterSession[] {
    const repositories = new Map(
      this.store.listRepositories().map(repo => [repo.id, repo]),
    );
    return this.master
      .listSessions()
      .filter(
        session =>
          Boolean(session.workspacePath) &&
          repositories.get(session.repoId)?.hubId === session.hubId,
      );
  }

  getTwinGraph(
    sessionId: string,
    _language: 'en' | 'zh-CN' = 'zh-CN',
    threadId?: string,
  ): TwinWorkflowGraph {
    if (threadId) {
      return projectChiefTwinGraph(
        this.store,
        sessionId,
        emptyTwinGraph(sessionId, ''),
        threadId,
      );
    }
    const session = this.store.v4.getSessionOrThrow(sessionId);
    const coordinator = this.master.gateway
      .listAgents()
      .find(a => a.id === 'chief-supervisor');
    const base = emptyTwinGraph(
      sessionId,
      session.title,
      coordinator?.resolvedModelLabel || 'Native CLI',
    );
    return projectChiefTwinGraph(this.store, sessionId, base);
  }

  getOverview(language: 'en' | 'zh-CN' = 'zh-CN'): SuperAgentOverviewPayload {
    const isEn = language === 'en';
    const sessions = this.listProjectSessions();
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
    const recoveries = this.master.runAcceptance.pendingRecoveries({all: true});
    const prompts = this.master.collab.pendingProjectDecisions();
    const allUnifiedThreads = listUnifiedThreads(this.store, this.master);

    for (const session of sessions) {
      const twin = this.getTwinGraph(session.id, language);
      const workflowTitle = session.title;
      const approvals = this.master.commands.registry.listApprovals(
        session.id,
        'pending',
      );

      let sessionNeeds = 0;
      for (const entry of prompts) {
        if (entry.sessionId !== session.id) continue;
        const {question} = entry.payload;
        if (typeof question !== 'string' || !question.trim()) continue;
        sessionNeeds++;
        needsYou.push({
          id: 'att:prompt:' + entry.entryId,
          sessionId: session.id,
          workflowTitle,
          prompt: {entryId: entry.entryId, channelId: entry.channelId},
          stage: 'person_answer',
          impact: 'unknown',
          title: isEn ? 'Waiting for your reply' : '等待你的答复',
          question,
          options: [],
          recommendedOptionId: '',
          sourceLabel: isEn ? 'Project chat' : '项目对话',
          createdAt: entry.createdAt,
        });
      }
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

      for (const request of recoveries) {
        if (request.sessionId !== session.id) continue;
        sessionNeeds++;
        needsYou.push({
          id: 'att:recovery:' + request.dispatchId,
          sessionId: session.id,
          workflowTitle,
          stage: 'person_blocked',
          impact: 'one_way_door',
          title:
            (isEn ? 'Review one retry · ' : '确认是否追加一次 · ') +
            request.title,
          question: request.failure,
          options: [],
          recommendedOptionId: '',
          sourceLabel: isEn ? 'Task recovery' : '任务恢复',
          createdAt: request.createdAt,
        });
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

      const checkpointsTotal = twin.nodes.filter(
        n => n.kind === 'checkpoint',
      ).length;
      const checkpointsPassed = twin.nodes.filter(
        n => n.kind === 'checkpoint' && n.status === 'passed',
      ).length;
      const sessionThreads = allUnifiedThreads.filter(
        t => t.sessionId === session.id,
      );
      totalSubThreads += sessionThreads.length;
      totalPassedCheckpoints += checkpointsPassed;
      totalRollbacks += twin.rollbackHistory.length;

      workflows.push({
        sessionId: session.id,
        title: session.title,
        workspaceLabel: basenameShort(session.workspacePath),
        source: 'project',
        stage: session.stage,
        executorLabel: twin.executor.modelLabel,
        totalCheckpoints: checkpointsTotal,
        passedCheckpoints: checkpointsPassed,
        contextStabilityScore: twin.contextStabilityScore,
        activeThreadCount: sessionThreads.length,
        needsYouCount: sessionNeeds,
        threads: sessionThreads.map(t => ({
          threadId: t.threadId,
          rootPostId: t.rootPostId ?? '',
          title: t.title,
          status: t.status,
          colorToken: t.colorToken,
          activeAgentId: t.botId ?? 'chief-supervisor',
          summary: t.lastSummary ?? '',
          source: t.source,
          threadKind: t.threadKind,
          botId: t.botId,
          botName: t.botName,
          vendorBrand: t.vendorBrand,
          modelLabel: t.modelLabel,
          activeTool: t.activeTool,
          isStalled: t.isStalled,
          heartbeatAt: t.heartbeatAt,
          eventCount: t.eventCount,
          parentThreadId: t.parentThreadId,
        })),
        updatedAt: session.updatedAt,
      });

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

    return {
      needsYou,
      workflows,
      threads: allUnifiedThreads,
      memoryItems: sortedMemory,
      proactiveRules: [],
      stats24h: {
        activeWorkflows: workflows.filter(w => w.stage !== 'delivered').length,
        activeSubThreads: Math.max(
          totalSubThreads,
          allUnifiedThreads.filter(t =>
            [
              'running',
              'starting',
              'monitoring',
              'waiting',
              'awaiting_human',
              'queued',
              'stalled',
            ].includes(t.status),
          ).length,
        ),
        checkpointsPassed: totalPassedCheckpoints,
        rollbacks: totalRollbacks,
        healthyExecutors: 0,
        totalNeedsYou: workflows.reduce(
          (count, w) => count + w.needsYouCount,
          0,
        ),
      },
      generatedAt: new Date().toISOString(),
    };
  }
}
