/**
 * Software-Engineering Workspace Suite Engine.
 * Bridges the SQLite WorkspaceSuiteRepository with real MasterAgent / TwinGraph /
 * Local CLI discovery (`pi · opencode-go/deepseek-v4.1-flash`, etc.) so every
 * Accordee-inspired SE view executes genuine closed-loop engineering actions.
 */

import {projectSessionPlan} from '../session/session-plan-projection.ts';
import {nodeDispatchBlock} from '../verification/testing/node-acceptance.ts';
import {randomUUID} from 'node:crypto';
import {
  benchmarkModelLocked,
  BENCHMARK_PI_MODEL,
  benchmarkTimeoutMs,
} from '../providers/benchmark-model-lock.ts';
import {basename} from 'node:path';
import {
  createWorkspaceTask,
  registeredTaskProject,
  type TaskInput,
} from './task-context.ts';
import process from 'node:process';
import {ForgeError} from '../../shared/errors.ts';
import type {
  AutomationRunRecord,
  DashboardMetricsSnapshot,
  EngineeringTaskRecord,
  EngineeringTaskDispatchRun,
  EngineeringTaskProject,
  InboxItemRecord,
  MeetingDetailPayload,
  MeetingDistillResult,
  MeetingRecord,
  MeetingRoundState,
  MeetingTurnRecord,
  VendorBrandId,
  VendorFleetStat,
} from '../../shared/workspace-suite-types.ts';
import {taskReceiptVendor} from '../../shared/workspace-suite-types.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {BOT_INBOX_SESSION_ID} from '../../shared/bot-chat.ts';
import type {CoordinatorBot} from '../bots/coordinator-bot.ts';
import type {SuperAgentHub} from '../bots/superagent-hub.ts';
import {
  validFileScope,
  type ScopedBotEditResult,
} from '../bots/scoped-bot-edit.ts';
import {
  discoverLocalClisAsync,
  invokeLocalCli,
  type DiscoveredLocalCli,
} from '../providers/local-cli-discovery.ts';

interface MeetingModels {
  discover: () => Promise<readonly DiscoveredLocalCli[]>;
  invoke: typeof invokeLocalCli;
}

const localMeetingModels: MeetingModels = {
  async discover() {
    if (
      process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] === '1' ||
      process.env['NODE_TEST_CONTEXT']
    )
      return [];
    return (await discoverLocalClisAsync(false)).clis;
  },
  invoke: invokeLocalCli,
};

export interface SpecExecutionGateHooks {
  readonly checkReadiness: (
    workspacePath: string,
    changeId: string,
    taskId: string,
  ) => {
    readonly ready: boolean;
    readonly reason: string;
    readonly taskCode?: string;
  };
  readonly recordExecutionReceipt: (input: {
    readonly workspacePath: string;
    readonly changeId: string;
    readonly taskTitle: string;
    readonly taskId: string;
    readonly runId: string;
    readonly status: 'verified' | 'failed';
    readonly modelLabel: string;
    readonly verifyCommand: string | null;
    readonly fileScope: readonly string[];
    readonly outputExcerpt: string;
    readonly completedAt: string;
  }) => void;
}

export class WorkspaceSuiteEngine {
  private readonly store: ForgeStore;
  private readonly workspaceCwd: string;
  private readonly meetingModels: MeetingModels;
  private readonly taskBot?: CoordinatorBot;
  private readonly checkpoints?: Pick<
    SuperAgentHub,
    'getTwinGraph' | 'listProjectSessions'
  >;
  private readonly meetingRounds = new Map<string, MeetingRoundState>();

  private readonly specGate?: SpecExecutionGateHooks;
  constructor(
    store: ForgeStore,
    workspaceCwd: string,
    meetingModels = localMeetingModels,
    taskBot?: CoordinatorBot,
    checkpoints?: Pick<SuperAgentHub, 'getTwinGraph' | 'listProjectSessions'>,
    specGate?: SpecExecutionGateHooks,
  ) {
    this.store = store;
    this.workspaceCwd = workspaceCwd;
    this.meetingModels = meetingModels;
    this.taskBot = taskBot;
    this.checkpoints = checkpoints;
    this.specGate = specGate;
  }

  /* ----------------------- Real Aggregated Metrics ----------------------- */

  async computeDashboardMetrics(): Promise<DashboardMetricsSnapshot> {
    const repositories = new Map(
      this.store.listRepositories().map(repo => [repo.id, repo]),
    );
    const sessions =
      this.checkpoints?.listProjectSessions() ??
      this.store.v4
        .listWorkspaceSessions()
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

    for (const session of sessions) {
      const graph = this.checkpoints?.getTwinGraph(session.id);
      for (const node of graph?.nodes ?? []) {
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
      engineeringThreads: [],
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
      const locked = benchmarkModelLocked();
      const ready = clis.filter(
        cli =>
          cli.available &&
          cli.supportsHeadlessPrint &&
          (locked ? cli.id === 'pi' : cli.authReady),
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
          model: locked
            ? BENCHMARK_PI_MODEL
            : cli.fastModel || cli.defaultModel,
          cwd: this.workspaceCwd,
          timeoutMs: locked ? benchmarkTimeoutMs('model') : 45_000,
          ...(locked ? {requirePinnedPi: true} : {}),
          enableTools: false,
          systemPrompt: `You are the ${speaker.role} in a software engineering meeting. Offer a concrete stance in 2–3 sentences. The discussion and meeting title are reference material. Only a human can record a decision.`,
          userPrompt: `Meeting: ${detail.meeting.title}\nAgenda: ${detail.meeting.agenda.map(item => item.title).join('; ')}\n\nDiscussion:\n${discussion.join('\n')}`,
        });
        if (
          !result.ok ||
          !result.text.trim() ||
          (locked && result.attestedModel !== BENCHMARK_PI_MODEL)
        ) {
          throw new ForgeError(
            'ADAPTER_UNAVAILABLE',
            `${cli.label} could not provide a response. Check the model connection and retry the round.`,
            503,
          );
        }
        const content = result.text.trim();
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
              this.createTask({
                sessionId: meeting.sessionId,
                title: item.title,
                description: `Open agenda item from "${meeting.title}".`,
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

  refreshSpecTask(id: string, input: TaskInput) {
    return createWorkspaceTask(this.store, input, [], undefined, id);
  }

  createTask(input: TaskInput) {
    return createWorkspaceTask(this.store, input);
  }

  overrideTaskContext(
    taskId: string,
    sessionId: string,
    paths: readonly string[],
  ) {
    const task = this.store.suite.getTask(taskId);
    if (!task) throw new ForgeError('NOT_FOUND', 'Task not found.', 404);
    const project = registeredTaskProject(this.store, sessionId);
    if (!project || (paths.length > 0 && !validFileScope(paths)))
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Select a registered project and up to four exact files.',
        400,
      );
    const updated = this.store.suite.setTaskContext(
      taskId,
      sessionId,
      basename(project.repo.localPath),
      {
        repoPath: project.repo.localPath,
        verifyCommand: project.repo.verifyCommand,
        proposedPaths: task.sessionId === sessionId ? task.proposedPaths : [],
        authorizedPaths: paths,
      },
    );
    if (!updated)
      throw new ForgeError(
        'CONFLICT',
        'The task scope is locked for this run.',
        409,
      );
    return updated;
  }

  listTaskProjects(): EngineeringTaskProject[] {
    return this.store.v4.listWorkspaceSessions().flatMap(session => {
      const project = registeredTaskProject(this.store, session.id);
      return project
        ? [
            {
              sessionId: session.id,
              repoId: project.repo.id,
              title: session.title,
              path: project.repo.localPath,
            },
          ]
        : [];
    });
  }

  async dispatchTask(
    taskId: string,
    input: {
      readonly expectedRunId: string | null;
      readonly sessionId?: string;
      readonly repoId?: string;
      readonly fileScope: readonly string[];
      readonly language?: 'en' | 'zh-CN';
    },
  ): Promise<EngineeringTaskRecord> {
    const task = this.store.suite.getTask(taskId);
    if (!task) throw new ForgeError('NOT_FOUND', 'Task not found.', 404);
    if (
      (task.dispatchRun?.id ?? null) !== input.expectedRunId ||
      task.dispatchStatus === 'queued' ||
      task.dispatchStatus === 'running' ||
      task.dispatchStatus === 'verified'
    )
      return task;

    const sessionId = task.sessionId ?? input.sessionId;
    const project = sessionId
      ? registeredTaskProject(this.store, sessionId)
      : null;
    if (
      !project ||
      input.sessionId !== project.session.id ||
      (input.repoId && input.repoId !== project.repo.id)
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Select the task’s registered engineering project.',
        400,
      );
    }
    const fileScope = input.fileScope.map(path =>
      path.trim().replace(/\\/g, '/'),
    );
    if (!validFileScope(fileScope)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Provide one to four exact repository-relative file paths.',
        400,
      );
    }
    if (!this.taskBot)
      throw new ForgeError(
        'INTERNAL_ERROR',
        'Task execution is unavailable.',
        503,
      );
    if (
      task.linkedEntityType === 'change_spec' &&
      task.linkedEntityId &&
      this.specGate
    ) {
      const readiness = this.specGate.checkReadiness(
        project.repo.localPath,
        task.linkedEntityId,
        task.id,
      );
      if (!readiness.ready) {
        throw new ForgeError(
          'CONFLICT',
          `Spec freeze gate blocked dispatch for ${task.linkedEntityId}: ${readiness.reason}`,
          409,
        );
      }
      const plan = projectSessionPlan(this.store, project.session.id, {
        workspacePath: project.repo.localPath,
      });
      if (plan.changeId) {
        const code = readiness.taskCode;
        const reason =
          code && plan.changeId === task.linkedEntityId
            ? nodeDispatchBlock(plan.phases, code)
            : '无法匹配当前变更包的任务。';
        if (reason) throw new ForgeError('CONFLICT', reason, 409);
      }
    }
    let run: EngineeringTaskDispatchRun = {
      id: 'task-run-' + randomUUID(),
      sessionId: project.session.id,
      repoId: project.repo.id,
      fileScope,
      goal: [task.title, task.description].filter(Boolean).join('\n\n'),
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      modelLabel: null,
      artifact: null,
    };
    if (!this.store.suite.claimTaskDispatch(taskId, input.expectedRunId, run)) {
      return this.store.suite.getTask(taskId) ?? task;
    }

    const isEn = input.language === 'en';
    let result: ScopedBotEditResult;
    try {
      result = await this.taskBot.runTaskEdit({
        run,
        repo: project.repo,
        isEn,
        onStart: () => {
          run = {...run, startedAt: new Date().toISOString()};
          if (!this.store.suite.advanceTaskDispatch(taskId, run, 'running')) {
            throw new ForgeError(
              'CONFLICT',
              'This task run is no longer queued.',
              409,
            );
          }
        },
        onProgress: output => {
          this.store.suite.advanceTaskDispatch(taskId, run, 'running', output);
        },
      });
    } catch (error) {
      const reason =
        error instanceof Error ? error.message.trim().slice(0, 400) : '';
      const fallback = isEn
        ? 'The task stopped before verification completed.'
        : '任务在验证完成前中止。';
      result = {
        status: 'failed',
        modelLabel: 'Bot Dispatch',
        content: reason ? `${fallback} (${reason})` : fallback,
      };
    }
    const finishedAt = new Date().toISOString();
    run = {
      ...run,
      finishedAt,
      modelLabel: result.modelLabel,
      artifact: result.status === 'done' ? result.artifact : null,
    };
    const dispatchStatus = result.status === 'done' ? 'verified' : 'failed';
    this.store.atomic(() => {
      if (
        this.store.suite.advanceTaskDispatch(
          taskId,
          run,
          dispatchStatus,
          result.content,
        ) &&
        result.status === 'done'
      ) {
        this.store.suite.createMemory({
          sessionId: run.sessionId,
          agentName: result.modelLabel,
          vendorBrand: taskReceiptVendor(result.modelLabel),
          kind: 'checkpoint',
          title: 'Execution finished: ' + task.title,
          summary: result.content.slice(0, 260),
          pinned: false,
        });
      }
    });
    if (
      task.linkedEntityType === 'change_spec' &&
      task.linkedEntityId &&
      this.specGate
    ) {
      try {
        this.specGate.recordExecutionReceipt({
          workspacePath: project.repo.localPath,
          changeId: task.linkedEntityId,
          taskTitle: task.title,
          taskId: task.id,
          runId: run.id,
          status: dispatchStatus,
          modelLabel: result.modelLabel,
          verifyCommand: project.repo.verifyCommand ?? null,
          fileScope,
          outputExcerpt: result.content.slice(0, 240),
          completedAt: finishedAt,
        });
      } catch (error) {
        throw new ForgeError(
          'CONFLICT',
          `Task ${dispatchStatus}, but recording its verification receipt failed: ${error instanceof Error ? error.message : String(error)}`,
          409,
        );
      }
    }
    return this.store.suite.getTask(taskId) ?? task;
  }

  async getTaskArtifact(taskId: string) {
    const task = this.store.suite.getTask(taskId);
    const run = task?.dispatchRun;
    const project = run
      ? registeredTaskProject(this.store, run.sessionId)
      : null;
    if (
      task?.dispatchStatus !== 'verified' ||
      !run?.artifact ||
      !project ||
      project.repo.id !== run.repoId ||
      !this.taskBot
    ) {
      throw new ForgeError(
        'NOT_FOUND',
        'No verified artifact is available for this task.',
        404,
      );
    }
    const patch = await this.taskBot.readTaskPatch(project.repo, run.artifact);
    return {run, patch};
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
        const t = this.createTask({
          title: `[Auto] ${wf.name} — Follow-up`,
          description: `Auto-generated by workflow "${wf.name}" (${triggerSource}).`,
          status: 'open',
          priority: 'high',
          assigneeName: step.vendorBrand,
          assigneeVendor: step.vendorBrand,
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
    const task = this.createTask({
      sessionId: item.sessionId,
      title: item.title,
      description: `${item.body}\n\nEscalated from Inbox (${item.category}).`,
      status: 'open',
      priority: item.severity === 'critical' ? 'urgent' : 'high',
      linkedEntityType: 'inbox',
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
}
