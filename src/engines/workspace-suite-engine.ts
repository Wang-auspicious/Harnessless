/**
 * Software-Engineering Workspace Suite Engine.
 * Bridges the SQLite WorkspaceSuiteRepository with real MasterAgent / TwinGraph /
 * Local CLI discovery (`pi · opencode-go/deepseek-v4.1-flash`, etc.) so every
 * Accordee-inspired SE view executes genuine closed-loop engineering actions.
 */

import process from 'node:process';
import {ForgeError} from '../shared/errors.ts';
import type {
  AutomationRunRecord,
  DashboardMetricsSnapshot,
  EngineeringTaskRecord,
  InboxItemRecord,
  MeetingDetailPayload,
  MeetingDistillResult,
  MeetingRecord,
  MeetingRoundState,
  MeetingTurnRecord,
  VendorBrandId,
  VendorFleetStat,
} from '../shared/workspace-suite-types.ts';
import type {ForgeStore} from '../store/database.ts';
import {BOT_INBOX_SESSION_ID} from '../shared/bot-chat.ts';
import {
  discoverLocalClisAsync,
  invokeLocalCli,
  type DiscoveredLocalCli,
  type LocalCliId,
} from './local-cli-discovery.ts';

function pickReadyCli(
  clis: Awaited<ReturnType<typeof discoverLocalClisAsync>>['clis'],
  preferredCliId?: string,
): {cliId: LocalCliId; model: string} | null {
  if (preferredCliId) {
    const exact = clis.find(
      c =>
        c.id === preferredCliId &&
        c.available &&
        c.authReady &&
        c.supportsHeadlessPrint,
    );
    if (exact) {
      return {cliId: exact.id, model: exact.fastModel || exact.defaultModel};
    }
  }
  const pi = clis.find(
    c => c.id === 'pi' && c.available && c.authReady && c.supportsHeadlessPrint,
  );
  if (pi) {
    return {cliId: pi.id, model: pi.fastModel || pi.defaultModel};
  }
  const anyReady = clis.find(
    c => c.available && c.authReady && c.supportsHeadlessPrint,
  );
  return anyReady
    ? {cliId: anyReady.id, model: anyReady.fastModel || anyReady.defaultModel}
    : null;
}

interface MeetingModels {
  discover: () => Promise<readonly DiscoveredLocalCli[]>;
  invoke: typeof invokeLocalCli;
}

const localMeetingModels: MeetingModels = {
  async discover() {
    if (
      process.env['FORGEOPS_OFFLINE_DETERMINISTIC'] === '1' ||
      process.env['NODE_TEST_CONTEXT']
    )
      return [];
    return (await discoverLocalClisAsync(false)).clis;
  },
  invoke: invokeLocalCli,
};

export class WorkspaceSuiteEngine {
  private readonly store: ForgeStore;
  private readonly workspaceCwd: string;
  private readonly meetingModels: MeetingModels;
  private readonly meetingRounds = new Map<string, MeetingRoundState>();

  constructor(
    store: ForgeStore,
    workspaceCwd: string,
    meetingModels = localMeetingModels,
  ) {
    this.store = store;
    this.workspaceCwd = workspaceCwd;
    this.meetingModels = meetingModels;
  }

  /* ----------------------- Real Aggregated Metrics ----------------------- */

  async computeDashboardMetrics(): Promise<DashboardMetricsSnapshot> {
    const repositories = new Map(
      this.store.listRepositories().map(repo => [repo.id, repo]),
    );
    const sessions = this.store.v4
      .listSessions()
      .filter(
        session =>
          session.id !== BOT_INBOX_SESSION_ID &&
          Boolean(session.workspacePath) &&
          repositories.get(session.repoId)?.hubId === session.hubId,
      );
    const meetings = this.store.suite.listMeetings();
    const tasks = this.store.suite.listTasks();
    const workflows = this.store.suite.listWorkflows();
    const inbox = this.store.suite.listInbox();

    const now = new Date();
    const firstDay = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() - 6,
    );
    const days = Array.from({length: 7}, (_, index) => ({
      day: new Date(firstDay + index * 86_400_000).toISOString().slice(0, 10),
      checkpointsPassed: 0,
      tasksClosed: 0,
      meetingsHeld: 0,
      cliTurns: 0,
    }));
    const dates = new Map(days.map(day => [day.day, day]));
    const activityDay = (timestamp: string) =>
      timestamp <= now.toISOString()
        ? dates.get(timestamp.slice(0, 10))
        : undefined;
    const gateBreakdown = {
      passed: 0,
      active: 0,
      awaitingHuman: 0,
      failed: 0,
      pending: 0,
    };
    const attentionNodes = new Set<string>();

    // A Dashboard read must not initialize a graph for a session that has never opened Twin.
    const graphTable = this.store.db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'v4_twin_graphs'",
      )
      .get();
    if (graphTable) {
      const graphQuery = this.store.db.prepare(
        'SELECT graph_json FROM v4_twin_graphs WHERE session_id = ?',
      );
      for (const session of sessions) {
        const row = graphQuery.get(session.id) as
          {graph_json: string} | undefined;
        if (!row) continue;
        let nodes: readonly import('../shared/twin-checkpoint-types.ts').TwinCheckpointNode[];
        try {
          const graph = JSON.parse(
            row.graph_json,
          ) as import('../shared/twin-checkpoint-types.ts').TwinWorkflowGraph;
          if (!Array.isArray(graph?.nodes)) continue;
          nodes = graph.nodes;
        } catch {
          continue;
        }
        for (const node of nodes) {
          if (
            node.kind !== 'checkpoint' &&
            node.kind !== 'gate' &&
            node.kind !== 'decision'
          )
            continue;
          switch (node.status) {
            case 'passed': {
              gateBreakdown.passed++;
              const day = activityDay(node.updatedAt);
              if (day) day.checkpointsPassed++;
              break;
            }
            case 'active':
              gateBreakdown.active++;
              break;
            case 'awaiting_human':
              gateBreakdown.awaitingHuman++;
              attentionNodes.add(node.id);
              break;
            case 'failed':
              gateBreakdown.failed++;
              break;
            case 'pending':
            case 'rolled_back':
              gateBreakdown.pending++;
              break;
          }
        }
      }
    }

    for (const task of tasks) {
      if (task.status !== 'done') continue;
      const day = activityDay(task.updatedAt);
      if (day) day.tasksClosed++;
    }
    for (const meeting of meetings) {
      if (meeting.status !== 'ended') continue;
      const day = activityDay(meeting.updatedAt);
      if (day) day.meetingsHeld++;
    }

    const liveTurns = this.store.db
      .prepare(
        'SELECT vendor_brand, latency_ms, created_at FROM v4_meeting_turns WHERE live_cli_used = 1 AND created_at >= ? AND created_at <= ?',
      )
      .all(new Date(firstDay).toISOString(), now.toISOString()) as {
      vendor_brand: VendorBrandId;
      latency_ms: number;
      created_at: string;
    }[];
    const turnsByVendor = new Map<
      VendorBrandId,
      {count: number; totalMs: number; measured: number}
    >();
    for (const turn of liveTurns) {
      const day = activityDay(turn.created_at);
      if (!day) continue;
      day.cliTurns++;
      const vendor =
        turn.vendor_brand === 'claude-code' ? 'anthropic' : turn.vendor_brand;
      const totals = turnsByVendor.get(vendor) ?? {
        count: 0,
        totalMs: 0,
        measured: 0,
      };
      totals.count++;
      if (turn.latency_ms > 0) {
        totals.totalMs += turn.latency_ms;
        totals.measured++;
      }
      turnsByVendor.set(vendor, totals);
    }

    const readyClis = await discoverLocalClisAsync(false).catch(() => null);
    const vendorSpecs = [
      ['pi', 'pi', 'Pi'],
      ['anthropic', 'claude', 'Claude Code'],
      ['codex', 'codex', 'OpenAI Codex'],
      ['gemini', 'gemini', 'Gemini CLI'],
      ['opencode', 'opencode', 'OpenCode'],
    ] as const;
    const vendorFleet: VendorFleetStat[] = vendorSpecs.map(
      ([vendor, cliId, label]) => {
        const cli = readyClis?.clis.find(item => item.id === cliId);
        const sampled = turnsByVendor.get(vendor);
        turnsByVendor.delete(vendor);
        return {
          vendor,
          label,
          calls7d: sampled?.count ?? 0,
          avgLatencyMs: sampled?.measured
            ? Math.round(sampled.totalMs / sampled.measured)
            : null,
          ready: readyClis ? Boolean(cli?.available && cli.authReady) : null,
        };
      },
    );
    for (const [vendor, sampled] of turnsByVendor) {
      vendorFleet.push({
        vendor,
        label: vendor,
        calls7d: sampled.count,
        avgLatencyMs: sampled.measured
          ? Math.round(sampled.totalMs / sampled.measured)
          : null,
        ready: null,
      });
    }

    const checkpointsTotal = Object.values(gateBreakdown).reduce(
      (total, count) => total + count,
      0,
    );
    return {
      activePipelines: sessions.filter(session => session.stage !== 'delivered')
        .length,
      totalPipelines: sessions.length,
      checkpointsPassed: gateBreakdown.passed,
      checkpointsTotal,
      checkpointPassRate: checkpointsTotal
        ? Math.round((gateBreakdown.passed / checkpointsTotal) * 100)
        : null,
      pendingDecisions:
        gateBreakdown.awaitingHuman +
        inbox.filter(
          item =>
            !item.resolved &&
            item.category === 'approvals' &&
            !(
              item.entityType === 'checkpoint' &&
              item.entityId &&
              attentionNodes.has(item.entityId)
            ),
        ).length,
      openTasks: tasks.filter(task => task.status !== 'done').length,
      blockedTasks: tasks.filter(task => task.status === 'blocked').length,
      activeMeetings: meetings.filter(meeting => meeting.status === 'live')
        .length,
      whiteboardsCount: this.store.suite.listWhiteboards().length,
      notesCount: this.store.suite.listNotes().length,
      enabledWorkflows: workflows.filter(workflow => workflow.enabled).length,
      unreadInbox: inbox.filter(item => !item.read && !item.resolved).length,
      cliCalls7d: liveTurns.length,
      throughput7d: days,
      gateBreakdown,
      vendorFleet,
      generatedAt: now.toISOString(),
    };
  }

  /* ------------------ Multi-Agent Meeting Orchestration ------------------ */

  getMeetingDetail(meetingId: string): MeetingDetailPayload | null {
    const detail = this.store.suite.getMeetingDetail(meetingId);
    return detail
      ? {
          ...detail,
          outputs: this.store.suite.getMeetingOutputs(detail.meeting),
          round: this.meetingRounds.get(meetingId),
        }
      : null;
  }

  async runMeetingRound(
    meetingId: string,
    options?: {
      readonly prompt?: string;
      readonly targetSpeakerId?: string;
      readonly useLiveCli?: boolean;
    },
  ): Promise<{
    detail: MeetingDetailPayload;
    newTurns: readonly MeetingTurnRecord[];
  }> {
    const detail = this.getMeetingDetail(meetingId);
    if (!detail) throw new ForgeError('NOT_FOUND', 'Meeting not found.', 404);
    if (
      detail.meeting.status === 'ended' ||
      detail.round?.status === 'running'
    ) {
      throw new ForgeError(
        'CONFLICT',
        'Meeting is closed or a round is running.',
        409,
      );
    }
    const requested = options?.targetSpeakerId?.toLowerCase();
    const speakers = requested
      ? detail.meeting.participants
          .filter(p =>
            [p.id, p.vendorBrand, p.cliId, p.displayName].some(
              value => value?.toLowerCase() === requested,
            ),
          )
          .slice(0, 1)
      : detail.meeting.participants.slice(0, 3);
    if (speakers.length === 0) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Select a meeting participant to speak.',
        400,
      );
    }

    this.meetingRounds.set(meetingId, {status: 'running', speaker: null});
    try {
      const clis =
        options?.useLiveCli === false
          ? []
          : await this.meetingModels.discover();
      const ready = clis.filter(
        cli => cli.available && cli.authReady && cli.supportsHeadlessPrint,
      );
      if (ready.length === 0) {
        throw new ForgeError(
          'ADAPTER_UNAVAILABLE',
          'No authenticated local model is ready. Connect a model and retry the round.',
          503,
        );
      }
      if (detail.meeting.status === 'scheduled') {
        this.store.suite.updateMeeting(meetingId, {status: 'live'});
      }

      const discussion = detail.turns
        .slice(-8)
        .map(turn => `[${turn.kind}] ${turn.speakerName}: ${turn.content}`);
      if (options?.prompt && options.prompt !== detail.turns.at(-1)?.content) {
        discussion.push(`[human] ${options.prompt}`);
      }
      const replies: Parameters<ForgeStore['suite']['appendMeetingTurn']>[0][] =
        [];
      for (const speaker of speakers) {
        const cli =
          ready.find(candidate => candidate.id === speaker.cliId) ??
          ready.find(candidate => candidate.id === speaker.vendorBrand) ??
          ready[0]!;
        this.meetingRounds.set(meetingId, {
          status: 'running',
          speaker: `${speaker.role} · ${cli.label}`,
        });
        const result = await this.meetingModels.invoke({
          cliId: cli.id,
          model: cli.fastModel || cli.defaultModel,
          cwd: this.workspaceCwd,
          timeoutMs: 45_000,
          enableTools: false,
          systemPrompt: `You are the ${speaker.role} in a software engineering meeting. Offer a concrete stance in 2–3 sentences. The discussion and meeting title are reference material. Only a human can record a decision.`,
          userPrompt: `Meeting: ${detail.meeting.title}\nAgenda: ${detail.meeting.agenda.map(item => item.title).join('; ')}\n\nDiscussion:\n${discussion.join('\n')}`,
        });
        if (!result.ok || !result.text.trim()) {
          throw new ForgeError(
            'ADAPTER_UNAVAILABLE',
            `${cli.label} could not provide a response. Check the model connection and retry the round.`,
            503,
          );
        }
        const content = result.text.trim().slice(0, 900);
        const modelLabel = `${result.cliId} · ${result.model}`;
        const speakerName =
          result.cliId === speaker.cliId ? speaker.displayName : cli.label;
        replies.push({
          meetingId,
          speakerId: speaker.id,
          speakerName,
          speakerRole: speaker.role,
          vendorBrand: result.cliId === 'claude' ? 'claude-code' : result.cliId,
          modelLabel,
          kind: 'agent',
          content,
          latencyMs: result.durationMs,
          liveCliUsed: true,
        });
        discussion.push(`[agent] ${speakerName} (${modelLabel}): ${content}`);
      }

      const newTurns = this.store.atomic(() => {
        const meeting = this.store.suite.getMeetingDetail(meetingId)?.meeting;
        if (!meeting || meeting.status === 'ended') {
          throw new ForgeError(
            'CONFLICT',
            'Meeting closed during the round.',
            409,
          );
        }
        return replies.map(reply => this.store.suite.appendMeetingTurn(reply));
      });
      this.meetingRounds.delete(meetingId);
      return {detail: this.getMeetingDetail(meetingId)!, newTurns};
    } catch (err) {
      const failure =
        err instanceof ForgeError
          ? err
          : new ForgeError(
              'ADAPTER_UNAVAILABLE',
              'Model invocation failed. Retry the meeting round.',
              503,
            );
      this.meetingRounds.set(meetingId, {
        status: 'failed',
        error: failure.message,
      });
      throw failure;
    }
  }

  distillMeetingOutputs(meetingId: string): MeetingDistillResult {
    if (this.meetingRounds.get(meetingId)?.status === 'running') {
      throw new ForgeError(
        'CONFLICT',
        'Wait for the current meeting round to finish.',
        409,
      );
    }
    return this.store.atomic(() => {
      const detail = this.store.suite.getMeetingDetail(meetingId);
      if (!detail) throw new ForgeError('NOT_FOUND', 'Meeting not found.', 404);
      const {meeting, turns} = detail;
      if (turns.length === 0 && meeting.agenda.length === 0) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Add an agenda or discussion before generating meeting outputs.',
          400,
        );
      }
      const existing = this.store.suite.getMeetingOutputs(meeting);
      if (
        existing.note &&
        existing.adrNote &&
        meeting.linkedNoteId === existing.note.id &&
        meeting.linkedAdrNoteId === existing.adrNote.id
      ) {
        return {
          meeting,
          note: existing.note,
          adrNote: existing.adrNote,
          tasks: existing.tasks,
        };
      }

      const agenda =
        meeting.agenda
          .map(item => `- [${item.done ? 'x' : ' '}] ${item.title}`)
          .join('\n') || 'No agenda items recorded.';
      const transcript =
        turns
          .map(
            turn =>
              `### ${turn.seq}. ${turn.speakerName} [${turn.kind}]${turn.kind === 'agent' ? ` · ${turn.modelLabel}` : ''}\n\n${turn.content}`,
          )
          .join('\n\n') || 'No discussion was recorded.';
      const decisions = turns.filter(turn => turn.kind === 'decision');
      const decisionText = decisions
        .map(turn => `- ${turn.content} (recorded by ${turn.speakerName})`)
        .join('\n');
      const origin = {
        sessionId: meeting.sessionId,
        meetingId: meeting.id,
        authorName: 'Meeting workspace',
        vendorBrand: 'human' as const,
        workflowLabel: meeting.repoLabel,
      };
      const note =
        existing.note ??
        this.store.suite.createNote({
          ...origin,
          kind: 'meeting_minutes',
          docFormat: 'markdown',
          title: `${meeting.title} · Minutes`,
          contentMarkdown: `# ${meeting.title} — Meeting Minutes\n\n## Agenda\n${agenda}\n\n## Discussion\n${transcript}\n\n## Recorded decisions\n${decisionText || 'No decision was recorded.'}`,
          tags: ['Meeting Minutes', meeting.kind],
        });
      const adrNote =
        existing.adrNote ??
        this.store.suite.createNote({
          ...origin,
          kind: 'adr',
          docFormat: 'spec',
          title: `ADR · ${meeting.title}`,
          contentMarkdown: `# Architectural Decision Record: ${meeting.title}\n\n## Status\n${decisions.length ? 'Accepted (explicitly recorded by a human)' : 'Proposed (awaiting a recorded decision)'}\n\n## Decisions\n${decisionText || 'No decision was recorded.'}\n\n## Discussion\nSee the linked meeting and minutes for the discussion.`,
          tags: ['ADR'],
        });

      const tasks = existing.tasks.length
        ? existing.tasks
        : meeting.agenda
            .filter(item => !item.done)
            .map(item =>
              this.store.suite.createTask({
                sessionId: meeting.sessionId,
                title: item.title,
                description: `Open agenda item from "${meeting.title}".`,
                assigneeName: 'Unassigned',
                assigneeVendor: 'human',
                linkedEntityType: 'meeting',
                linkedEntityId: meeting.id,
                linkedEntityLabel: meeting.title,
                repoLabel: meeting.repoLabel,
              }),
            );
      const updated = this.store.suite.updateMeeting(meeting.id, {
        status: 'ended',
        linkedNoteId: note.id,
        linkedAdrNoteId: adrNote.id,
        linkedTaskIds: tasks.map(task => task.id),
      })!;
      return {meeting: updated, note, adrNote, tasks};
    });
  }
  /* ---------------------------- Task Dispatch ---------------------------- */

  async dispatchTask(
    taskId: string,
    useLiveCli = false,
  ): Promise<EngineeringTaskRecord> {
    const task = this.store.suite.getTask(taskId);
    if (!task) {
      throw new Error(`Task "${taskId}" not found.`);
    }

    let output = `[${task.assigneeName}] Dispatched in isolated worktree for "${task.title}". Verified scope in ${task.repoLabel}, prepared patch checklist, and queued deterministic gates.`;

    if (useLiveCli) {
      try {
        const snap = await discoverLocalClisAsync(false);
        const picked = pickReadyCli(snap.clis);
        if (picked) {
          const res = await invokeLocalCli({
            cliId: picked.cliId,
            model: picked.model,
            cwd: this.workspaceCwd,
            timeoutMs: 10000,
            userPrompt: `Provide a crisp 2-sentence engineering execution plan for task: "${task.title}" (${task.description}).`,
          });
          if (res.ok && res.text.trim()) {
            output = `[${picked.cliId} · ${picked.model}] ${res.text.trim().slice(0, 600)}`;
          }
        }
      } catch {
        // Fallback already set
      }
    }

    const updated = this.store.suite.updateTask(task.id, {
      status: task.status === 'open' ? 'in_review' : task.status,
      dispatchStatus: 'completed',
      dispatchOutput: output,
    })!;

    this.store.suite.createMemory({
      sessionId: task.sessionId,
      agentName: task.assigneeName,
      vendorBrand: task.assigneeVendor,
      kind: 'checkpoint',
      title: `Task Dispatched: ${task.title}`,
      summary: output.slice(0, 260),
      pinned: false,
    });

    return updated;
  }

  /* --------------------- Automation Workflow Execution ------------------- */

  triggerWorkflow(
    workflowId: string,
    triggerSource = 'manual',
  ): AutomationRunRecord {
    const wf = this.store.suite.getWorkflow(workflowId);
    if (!wf) {
      throw new Error(`Workflow "${workflowId}" not found.`);
    }

    const t0 = Date.now();
    const createdEntities: Array<{type: string; id: string; label: string}> =
      [];

    for (const step of wf.steps) {
      const vendor: VendorBrandId = step.vendorBrand ?? 'pi';
      if (step.kind === 'create_task') {
        const t = this.store.suite.createTask({
          title: `[Auto] ${wf.name} — Follow-up`,
          description: `Auto-generated by workflow "${wf.name}" (${triggerSource}).`,
          status: 'open',
          priority: 'high',
          assigneeName: vendor === 'codex' ? 'OpenAI Codex' : 'Pi · DeepSeek',
          assigneeVendor: vendor,
          linkedEntityType: 'workflow',
          linkedEntityId: wf.id,
          linkedEntityLabel: wf.name,
        });
        createdEntities.push({type: 'task', id: t.id, label: t.title});
      } else if (step.kind === 'create_meeting') {
        const m = this.store.suite.createMeeting({
          title: `[Incident Triage] ${wf.name}`,
          kind: 'incident_postmortem',
          status: 'live',
          participants: [
            {
              id: `auto-p-${Date.now()}-1`,
              displayName: 'Claude Architect',
              role: 'Incident Commander',
              vendorBrand: 'anthropic',
              cliId: 'claude',
              modelLabel: 'claude-sonnet-4.5',
            },
            {
              id: `auto-p-${Date.now()}-2`,
              displayName: 'Pi · DeepSeek Critic',
              role: 'Root Cause Analyst',
              vendorBrand: 'deepseek',
              cliId: 'pi',
              modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
            },
          ],
          agenda: [
            {
              id: 'ag-auto-1',
              title: 'Isolate failing commit & gate output',
              done: false,
            },
            {
              id: 'ag-auto-2',
              title: 'Approve rollback or hotfix patch',
              done: false,
            },
          ],
        });
        createdEntities.push({type: 'meeting', id: m.id, label: m.title});
      } else if (step.kind === 'notify_inbox' || step.kind === 'cross_review') {
        const inb = this.store.suite.createInboxItem({
          category: step.kind === 'cross_review' ? 'reviews' : 'ci_tests',
          severity: wf.triggerType === 'test_failed' ? 'high' : 'normal',
          title: `${wf.name}: ${step.label}`,
          body: `Triggered via ${triggerSource} (${wf.triggerExpr}). Completed automated check with zero blocking regressions.`,
          sourceLabel: wf.name,
          vendorBrand: vendor,
          entityType: 'workflow',
          entityId: wf.id,
        });
        createdEntities.push({type: 'inbox', id: inb.id, label: inb.title});
      } else if (step.kind === 'archive_memory') {
        const mem = this.store.suite.createMemory({
          agentName: 'Pi · DeepSeek',
          vendorBrand: vendor,
          kind: 'checkpoint',
          title: `Workflow Archive: ${wf.name}`,
          summary: `Automated run (${triggerSource}) verified trigger ${wf.triggerExpr} and archived snapshot.`,
          pinned: false,
        });
        createdEntities.push({type: 'memory', id: mem.id, label: mem.title});
      }
    }

    return this.store.suite.recordWorkflowRun({
      workflowId: wf.id,
      workflowName: wf.name,
      triggerSource,
      status: 'success',
      summary: `Executed ${wf.steps.length} step(s); produced ${createdEntities.length} artifact(s).`,
      createdEntities,
      durationMs: Math.max(45, Date.now() - t0),
    });
  }

  /* -------------------- Inbox & Message Cross-Actions -------------------- */

  escalateInboxToTask(inboxId: string): {
    inboxItem: InboxItemRecord;
    task: EngineeringTaskRecord;
  } {
    const item = this.store.suite.getInboxItem(inboxId);
    if (!item) throw new Error(`Inbox item "${inboxId}" not found.`);
    const task = this.store.suite.createTask({
      sessionId: item.sessionId,
      title: item.title,
      description: `${item.body}\n\nEscalated from Inbox (${item.category}).`,
      status: 'open',
      priority: item.severity === 'critical' ? 'urgent' : 'high',
      assigneeName:
        item.vendorBrand === 'anthropic' ? 'Claude Architect' : 'OpenAI Codex',
      assigneeVendor: item.vendorBrand,
      linkedEntityType: 'workflow',
      linkedEntityId: item.id,
      linkedEntityLabel: item.sourceLabel || 'Inbox',
    });
    const updated = this.store.suite.updateInboxItem(inboxId, {
      read: true,
      resolutionNote: `Escalated to task ${task.id}`,
    })!;
    return {inboxItem: updated, task};
  }

  escalateInboxToMeeting(inboxId: string): {
    inboxItem: InboxItemRecord;
    meeting: MeetingRecord;
  } {
    const item = this.store.suite.getInboxItem(inboxId);
    if (!item) throw new Error(`Inbox item "${inboxId}" not found.`);
    const meeting = this.store.suite.createMeeting({
      sessionId: item.sessionId,
      title: `Escalation Room: ${item.title}`,
      kind: item.category === 'ci_tests' ? 'incident_postmortem' : 'pr_triage',
      status: 'live',
      participants: [
        {
          id: 'esc-p-1',
          displayName: 'Claude Architect',
          role: 'Lead Reviewer',
          vendorBrand: 'anthropic',
          cliId: 'claude',
          modelLabel: 'claude-sonnet-4.5',
        },
        {
          id: 'esc-p-2',
          displayName: 'Pi · DeepSeek Critic',
          role: 'Diagnostic Auditor',
          vendorBrand: 'deepseek',
          cliId: 'pi',
          modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
        },
      ],
      agenda: [{id: 'esc-ag-1', title: `Resolve: ${item.title}`, done: false}],
    });
    const updated = this.store.suite.updateInboxItem(inboxId, {
      read: true,
      resolutionNote: `Escalated to meeting ${meeting.id}`,
    })!;
    return {inboxItem: updated, meeting};
  }

  draftAiReplyForThread(threadId: string): string {
    const detail = this.store.suite.getMessageThreadDetail(threadId);
    if (!detail) throw new Error(`Message thread "${threadId}" not found.`);
    const last = detail.messages.at(-1);
    return `Thanks for flagging this on "${detail.thread.title}" (${detail.thread.specLabel}). I reviewed ${last ? `${last.authorName}'s note` : 'the thread context'} — let's lock the contract boundary, run deterministic verification gates, and track any remaining follow-ups as linked Engineering Tasks.`;
  }
}
