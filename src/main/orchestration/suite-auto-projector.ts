import {basename} from 'node:path';
import {sha256Canonical} from '../core/canonical-json.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {
  EngineeringTaskContext,
  EngineeringTaskStatus,
  VendorBrandId,
  WhiteboardEmbeddedEntity,
} from '../../shared/workspace-suite-types.ts';
import type {V4SseEvent} from '../../shared/v4-types.ts';
import {getChiefThread, listChiefThreads} from '../bots/chief-thread-tools.ts';
import {taskReceiptVendor} from '../../shared/workspace-suite-types.ts';
import {
  benchmarkModelLocked,
  BENCHMARK_PI_MODEL,
} from '../providers/benchmark-model-lock.ts';
import {validFileScope} from '../bots/scoped-bot-edit.ts';
import {projectSessionPlan} from '../session/session-plan-projection.ts';

const key = (kind: string, ...parts: string[]) =>
  'view-' + kind + '-' + sha256Canonical(parts).slice(0, 24);
type Fact = {
  id: number;
  kind: string;
  at: string;
  data: Record<string, unknown>;
};
type Card = {
  title: string;
  description: string;
  status: EngineeringTaskStatus;
  assigneeName: string;
  assigneeVendor: VendorBrandId;
  linkedEntityLabel: string;
};

export class SuiteAutoProjector {
  private readonly store: ForgeStore;
  private readonly benchmarkRepos: ReadonlySet<string>;
  private initialized = false;
  constructor(
    store: ForgeStore,
    benchmarkRepos: ReadonlySet<string> = new Set(),
  ) {
    this.store = store;
    this.benchmarkRepos = benchmarkRepos;
  }
  private project(sessionId: string) {
    const session = this.store.v4.getSession(sessionId);
    if (
      !session ||
      (session.sessionKind !== 'workspace' &&
        !(
          session.sessionKind === 'benchmark' &&
          benchmarkModelLocked() &&
          this.benchmarkRepos.has(session.repoId)
        ))
    )
      return null;
    const repo = this.store.getRepository(session.repoId);
    return repo && repo.hubId === session.hubId ? {session, repo} : null;
  }
  private record(source: string) {
    return this.store.db
      .prepare(
        'SELECT revision,record_id FROM v4_suite_projection_state WHERE source_key=?',
      )
      .get(source);
  }
  private saved(
    source: string,
    session: string,
    revision: string,
    record: string,
  ) {
    this.store.db
      .prepare(
        'INSERT INTO v4_suite_projection_state VALUES(?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET revision=excluded.revision,record_id=excluded.record_id',
      )
      .run(source, session, revision, record);
  }
  replayAll() {
    const sessions = this.store.v4.listSessions();
    for (const session of sessions) this.syncPlan(session.id);
    for (const thread of listChiefThreads(this.store))
      this.syncThread(thread.id);
    for (const m of this.store.suite.listMeetings())
      if (m.linkedAdrNoteId) this.syncMeeting(m.id);
    this.initialized = true;
  }
  ready() {
    if (!this.initialized) this.replayAll();
  }
  observe(event: V4SseEvent) {
    if (
      event.type === 'session.plan.updated' ||
      event.type === 'v4.plan.updated' ||
      event.type === 'v4.task.updated' ||
      event.type === 'v4.ship.ready'
    ) {
      this.syncPlan(event.sessionId);
    }
    if (
      event.type === 'session.journal.entry' &&
      event.entry.kind === 'plan_snapshot'
    ) {
      this.syncPlan(event.sessionId);
    }
  }

  private writeCard(
    id: string,
    sessionId: string,
    sourceId: string,
    sourceType: 'plan' | 'thread',
    repoLabel: string,
    context: EngineeringTaskContext,
    card: Card,
  ) {
    const existing = this.store.suite.getTask(id);
    if (!existing) {
      this.store.suite.createTask({
        id,
        sessionId,
        repoLabel,
        context,
        linkedEntityType: sourceType,
        linkedEntityId: sourceId,
        ...card,
      });
    } else {
      // A completed manual dispatch remains linked to its actual artifact.
      this.store.suite.updateTask(id, {
        ...card,
        status:
          existing.dispatchStatus === 'verified'
            ? existing.status
            : card.status,
      });
      this.store.db
        .prepare(
          'UPDATE v4_engineering_tasks SET linked_entity_label=?,context_json=? WHERE id=?',
        )
        .run(
          card.linkedEntityLabel,
          JSON.stringify({
            ...context,
            authorizedPaths:
              existing.repoPath === context.repoPath &&
              sha256Canonical([...existing.proposedPaths].sort()) ===
                sha256Canonical([...context.proposedPaths].sort())
                ? existing.authorizedPaths
                : [],
          }),
          id,
        );
    }
    this.store.db
      .prepare('DELETE FROM v4_suite_archived_tasks WHERE task_id=?')
      .run(id);
  }

  syncPlan(sessionId: string) {
    const project = this.project(sessionId);
    if (!project) return;
    const {session, repo} = project;
    const source = 'plan/' + sessionId;

    const planView = projectSessionPlan(this.store, sessionId);
    const useSinglePlan =
      (planView.source === 'journal_plan' ||
        planView.source === 'spec_tasks') &&
      planView.totalCount > 0;
    const legacyPlan =
      !useSinglePlan && session.activePlanId
        ? this.store.v4.getTaskPlan(session.activePlanId)
        : null;
    const activeLegacy =
      legacyPlan && legacyPlan.sessionId === sessionId ? legacyPlan : null;

    const planKey = useSinglePlan
      ? planView.source
      : activeLegacy
        ? activeLegacy.id
        : null;
    const nodes = useSinglePlan
      ? planView.phases.flatMap(phase =>
          phase.tasks.map(task => {
            const owner = task.ownerLabel ?? 'master';
            return {
              id: task.id,
              title: `${task.code}: ${task.title}`,
              description: phase.title,
              status: (task.status === 'completed'
                ? 'done'
                : task.status === 'blocked' || task.status === 'failed'
                  ? 'blocked'
                  : 'open') as EngineeringTaskStatus,
              assigneeName: owner,
              assigneeVendor:
                owner === 'master'
                  ? ('master' as VendorBrandId)
                  : taskReceiptVendor(owner),
              linkedEntityLabel: `${phase.title} · ${task.status}`,
              proposedPaths: [] as string[],
            };
          }),
        )
      : activeLegacy
        ? activeLegacy.tasks.map(node => ({
            id: node.id,
            title: node.title,
            description: node.description,
            status: (node.status === 'completed'
              ? 'done'
              : ['failed', 'paused'].includes(node.status)
                ? 'blocked'
                : 'open') as EngineeringTaskStatus,
            assigneeName: node.assignedKernel,
            assigneeVendor: (node.assignedKernel === 'gemini-cli'
              ? 'gemini'
              : node.assignedKernel) as VendorBrandId,
            linkedEntityLabel: 'Wave ' + node.waveIndex + ' · ' + node.status,
            proposedPaths: (Array.isArray(node.fileScope) ? node.fileScope : [])
              .filter(path => validFileScope([path]))
              .slice(0, 4),
          }))
        : [];

    if (!planKey || nodes.length === 0) {
      if (this.record(source)) {
        this.store.atomic(() => {
          this.store.db
            .prepare(
              "INSERT OR IGNORE INTO v4_suite_archived_tasks(task_id) SELECT record_id FROM v4_suite_projection_state WHERE session_id=? AND source_key LIKE 'wbs/%'",
            )
            .run(sessionId);
          this.saved(source, sessionId, 'no-active-plan', '');
        });
      }
      return;
    }

    const revision = sha256Canonical([planKey, nodes, repo.verifyCommand]);
    if (this.record(source)?.revision === revision) return;
    this.store.atomic(() => {
      const keep = new Set<string>();
      for (const node of nodes) {
        const nodeSource = `wbs/${sessionId}/${planKey}/${node.id}`;
        const prior = this.record(nodeSource);
        const id = String(
          prior?.record_id ?? key('plan', sessionId, planKey, node.id),
        );
        const nodeRevision = sha256Canonical([node, repo.verifyCommand]);
        if (prior?.revision !== nodeRevision) {
          this.writeCard(
            id,
            sessionId,
            node.id,
            'plan',
            basename(repo.localPath),
            {
              repoPath: repo.localPath,
              proposedPaths: node.proposedPaths,
              authorizedPaths: [],
              verifyCommand: repo.verifyCommand,
            },
            {
              title: node.title,
              description: node.description,
              status: node.status,
              assigneeName: node.assigneeName,
              assigneeVendor: node.assigneeVendor,
              linkedEntityLabel: node.linkedEntityLabel,
            },
          );
        }
        this.store.db
          .prepare('DELETE FROM v4_suite_archived_tasks WHERE task_id=?')
          .run(id);
        this.saved(nodeSource, sessionId, nodeRevision, id);
        keep.add(id);
      }
      const owned = this.store.db
        .prepare(
          `SELECT DISTINCT record_id AS id FROM v4_suite_projection_state
           WHERE session_id=? AND source_key LIKE 'wbs/%'`,
        )
        .all(sessionId);
      for (const item of owned) {
        const itemId = String(item.id);
        if (itemId && !keep.has(itemId)) {
          this.store.db
            .prepare('INSERT OR IGNORE INTO v4_suite_archived_tasks VALUES (?)')
            .run(itemId);
        }
      }
      this.saved(source, sessionId, revision, planKey);
    });
  }

  dashboardThreads() {
    this.ready();
    return listChiefThreads(this.store)
      .filter(t => this.project(t.sessionId) && t.sourcePostId)
      .map(t => ({
        threadId: t.id,
        sourcePostId: t.sourcePostId,
        sessionId: t.sessionId,
        repoId: t.repoId,
        title: t.title,
        status: t.status,
        branch: t.branch,
        taskId: key('thread', t.id),
        adrId: key('adr', t.id),
        whiteboardId: key('board', t.id),
      }));
  }

  syncMeeting(meetingId: string) {
    const detail = this.store.suite.getMeetingDetail(meetingId);
    if (!detail) return;
    const meeting = detail.meeting;
    if (
      !meeting?.sessionId ||
      !this.project(meeting.sessionId) ||
      !meeting.linkedAdrNoteId
    )
      return;
    const revision = sha256Canonical([
      meeting.status,
      meeting.title,
      meeting.linkedAdrNoteId,
      meeting.linkedNoteId,
      meeting.linkedTaskIds,
      detail.turns.map(t => [t.id, t.kind]),
    ]);
    const source = 'meeting/' + meeting.id;
    if (this.record(source)?.revision === revision) return;
    this.store.atomic(() => {
      const boardId = key('meeting-board', meeting.id);
      const items: WhiteboardEmbeddedEntity[] = [
        {
          id: key('decision', meeting.id),
          entityType: 'meeting_decision',
          entityId: meeting.id,
          title: meeting.title,
          subtitle: '会议来源',
          status: meeting.status,
          x: 40,
          y: 40,
          width: 260,
        },
        {
          id: key('meeting-adr', meeting.id),
          entityType: 'adr',
          entityId: meeting.linkedAdrNoteId!,
          title: '会议 ADR',
          subtitle: meeting.title,
          status: 'recorded',
          x: 342,
          y: 40,
          width: 260,
        },
        ...meeting.linkedTaskIds.map((id, index) => ({
          id: key('meeting-task', id),
          entityType: 'task' as const,
          entityId: id,
          title: this.store.suite.getTask(id)?.title ?? id,
          subtitle: meeting.title,
          status: this.store.suite.getTask(id)?.status ?? 'unknown',
          x: 40 + (index % 2) * 302,
          y: 200 + Math.floor(index / 2) * 150,
          width: 260,
        })),
      ];
      const board = this.store.suite.getWhiteboard(boardId);
      if (board)
        this.store.suite.updateWhiteboard(boardId, {
          embeddedEntities: [
            ...board.embeddedEntities.filter(e => !e.id.startsWith('view-')),
            ...items,
          ],
        });
      else
        this.store.suite.createWhiteboard({
          id: boardId,
          sessionId: meeting.sessionId,
          title: '会议白板 · ' + meeting.title,
          embeddedEntities: items,
        });
      const inbox = key('meeting-receipt', meeting.id);
      if (!this.store.suite.getInboxItem(inbox))
        this.store.suite.createInboxItem({
          id: inbox,
          sessionId: meeting.sessionId,
          title: '会议纪要与 ADR 已归档 · ' + meeting.title,
          category: 'meetings',
          body: '关联任务 ' + meeting.linkedTaskIds.length + ' 项。',
          sourceLabel: meeting.title,
          entityType: 'meeting',
          entityId: meeting.id,
        });
      for (const decision of detail.turns.filter(
        turn => turn.kind === 'decision',
      )) {
        const id = key('meeting-memory', meeting.id, decision.id);
        if (!this.store.suite.listMemories().some(m => m.id === id))
          this.store.suite.createMemory({
            id,
            sessionId: meeting.sessionId,
            kind: 'decision',
            agentName: decision.speakerName,
            vendorBrand: decision.vendorBrand,
            title: meeting.title,
            summary: decision.content,
            pinned: false,
          });
      }
      this.saved(source, meeting.sessionId!, revision, boardId);
    });
  }

  syncThread(threadId: string) {
    const thread = getChiefThread(this.store, threadId);
    if (!thread || !thread.sourcePostId) return;
    const project = this.project(thread.sessionId);
    if (!project || project.repo.id !== thread.repoId) return;
    const events: Fact[] = this.store.db
      .prepare(
        "SELECT id,kind,created_at,data_json FROM chief_thread_events WHERE thread_id=? AND kind<>'worker-progress' ORDER BY id",
      )
      .all(threadId)
      .map(r => ({
        id: Number(r.id),
        kind: String(r.kind),
        at: String(r.created_at),
        data: JSON.parse(String(r.data_json)),
      }));
    const source = 'thread/' + threadId;
    const revision = sha256Canonical([
      events.at(-1)?.id ?? 0,
      thread.status,
      thread.mode,
      thread.branch,
      thread.error,
      thread.targetFiles,
      project.repo.verifyCommand,
    ]);
    if (this.record(source)?.revision === revision) return;
    this.store.atomic(() => {
      const lastRollback = events.findLastIndex(e => e.kind === 'rollback');
      const active = lastRollback < 0 ? events : events.slice(lastRollback + 1);
      const gate = active.findLast(e => e.kind === 'gate');
      const checkpoint =
        active.findLast(
          e => e.kind === 'checkpoint' || e.kind === 'failed-checkpoint',
        ) ?? (lastRollback >= 0 ? events[lastRollback] : undefined);
      const checkpointId =
        checkpoint?.kind === 'failed-checkpoint'
          ? 'failed-' + checkpoint.id
          : String(
              checkpoint?.data.nodeId ?? checkpoint?.data.checkpointId ?? '',
            );
      const worker = active.findLast(e => e.kind === 'worker-end');
      const routing = active.findLast(
        e => e.kind === 'route-blocked' || e.kind === 'topology',
      );
      const routeBlocked = routing?.kind === 'route-blocked';
      const failed =
        thread.status === 'failed' ||
        (thread.status !== 'done' &&
          (routeBlocked ||
            checkpoint?.kind === 'failed-checkpoint' ||
            gate?.data.passed === false ||
            active.at(-1)?.kind === 'worker-failed'));
      const status: EngineeringTaskStatus = failed
        ? 'blocked'
        : thread.status === 'done'
          ? 'done'
          : gate?.data.passed === true ||
              (Boolean(worker) && thread.status === 'ready')
            ? 'in_review'
            : thread.status === 'paused' || thread.status === 'awaiting_human'
              ? 'blocked'
              : 'open';
      const id = key('thread', threadId);
      const repo = project.repo;
      const title = thread.title;
      const model =
        typeof worker?.data.model === 'string' ? worker.data.model : null;
      this.writeCard(
        id,
        thread.sessionId,
        threadId,
        'thread',
        basename(repo.localPath),
        {
          repoPath: repo.localPath,
          authorizedPaths: [],
          proposedPaths: thread.targetFiles
            .filter(p => validFileScope([p]))
            .slice(0, 4),
          verifyCommand: repo.verifyCommand,
        },
        {
          title,
          description: thread.goal,
          status,
          assigneeName: model ?? 'Unassigned',
          assigneeVendor:
            model === BENCHMARK_PI_MODEL
              ? 'deepseek'
              : model
                ? taskReceiptVendor(model)
                : 'unassigned',
          linkedEntityLabel: '研发线程 · ' + thread.status,
        },
      );
      const noteId = key('adr', threadId),
        boardId = key('board', threadId);
      const noteBody = [
        '线程 ' + threadId,
        '来源帖 ' + thread.sourcePostId,
        '工程 ' + repo.name,
        '执行模式 ' + thread.mode,
        '分支 ' + (thread.branch || '待分配'),
        '运行状态 ' + thread.status,
        routing
          ? '路由记录 ' +
            String(routing.data.decisionId || '') +
            ' · ' +
            String(routing.data.effect || routing.kind)
          : '',
        checkpoint
          ? '检查点 ' +
            checkpointId +
            ' ' +
            String(checkpoint.data.commitSha ?? '')
          : '',
        worker
          ? '执行回执 ' +
            String(worker.data.workerId) +
            ' · ' +
            String(worker.data.model ?? '型号待确认')
          : '',
        gate
          ? '验收 ' +
            String(gate.data.command) +
            ' · exit ' +
            String(gate.data.exitCode) +
            ' · ' +
            String(gate.data.commitSha)
          : '尚无当前版本的验收回执。',
      ]
        .filter(Boolean)
        .join('\n\n');
      const start = '<!-- chief:projection -->',
        end = '<!-- /chief:projection -->';
      const block = start + '\n' + noteBody + '\n' + end;
      const existingNote = this.store.suite
        .listNotes()
        .find(n => n.id === noteId);
      if (existingNote) {
        const original = existingNote.contentMarkdown;
        const a = original.indexOf(start),
          b = original.indexOf(end, a);
        const next =
          a >= 0 && b >= 0
            ? original.slice(0, a) + block + original.slice(b + end.length)
            : original + '\n\n' + block;
        if (next !== original)
          this.store.suite.updateNote(noteId, {contentMarkdown: next});
      } else
        this.store.suite.createNote({
          id: noteId,
          sessionId: thread.sessionId,
          kind: 'adr',
          title: '执行拓扑决策 · ' + title,
          docFormat: 'markdown',
          contentMarkdown: block,
          authorName: 'Harnessless Bot',
          vendorBrand: 'master',
          tags: ['线程投影'],
        });
      const entities: WhiteboardEmbeddedEntity[] = [
        {
          id: key('card-ref', threadId),
          entityType: 'task',
          entityId: id,
          title,
          subtitle: threadId,
          status,
          x: 40,
          y: 48,
          width: 265,
        },
        {
          id: key('adr-ref', threadId),
          entityType: 'adr',
          entityId: noteId,
          title: '执行拓扑决策',
          subtitle: thread.branch,
          status: thread.mode,
          x: 344,
          y: 48,
          width: 265,
        },
      ];
      if (checkpoint)
        entities.push({
          id: key('checkpoint-ref', threadId),
          entityType: 'twin_checkpoint',
          entityId: checkpointId,
          title: '当前检查点',
          subtitle: String(checkpoint.data.commitSha ?? ''),
          status:
            checkpoint.kind === 'failed-checkpoint' ? 'failed' : 'checkpoint',
          x: 40,
          y: 196,
          width: 265,
        });
      const board = this.store.suite.getWhiteboard(boardId);
      if (board) {
        const own = new Set([
          key('card-ref', threadId),
          key('adr-ref', threadId),
          key('checkpoint-ref', threadId),
        ]);
        this.store.suite.updateWhiteboard(boardId, {
          summary: thread.goal,
          embeddedEntities: [
            ...board.embeddedEntities.filter(e => !own.has(e.id)),
            ...entities,
          ],
        });
      } else
        this.store.suite.createWhiteboard({
          id: boardId,
          sessionId: thread.sessionId,
          title: '线程白板 · ' + title,
          template: 'architecture',
          summary: thread.goal,
          embeddedEntities: entities,
        });
      const warning = key('inbox', threadId);
      const old = this.store.suite.getInboxItem(warning);
      if (failed && !old)
        this.store.suite.createInboxItem({
          id: warning,
          sessionId: thread.sessionId,
          title: '需要复核 · ' + title,
          body:
            thread.error ||
            (routeBlocked
              ? '本次执行等待独立复核。路由记录 ' +
                String(routing.data.decisionId)
              : String(gate?.data.stderr || '线程报告执行失败。')),
          sourceLabel: threadId,
          category: 'ci_tests',
          severity: 'high',
          entityType: 'task',
          entityId: id,
        });
      else if (failed && old?.resolved)
        this.store.suite.updateInboxItem(warning, {
          read: false,
          resolved: false,
        });
      else if (!failed && old && !old.resolved)
        this.store.suite.updateInboxItem(warning, {
          resolved: true,
          resolutionNote: '来源线程状态已更新。',
        });
      for (const event of active.filter(e => e.kind === 'worker-end')) {
        const deliveryId = key('delivery', threadId, String(event.id));
        if (!this.store.suite.getInboxItem(deliveryId))
          this.store.suite.createInboxItem({
            id: deliveryId,
            sessionId: thread.sessionId,
            category: 'reviews',
            severity: 'normal',
            title: '工作者回执 · ' + String(event.data.title ?? title),
            body: String(event.data.summary ?? '完成执行。').slice(0, 900),
            sourceLabel: threadId,
            entityType: 'task',
            entityId: id,
          });
      }
      if (lastRollback >= 0) {
        for (const event of events.slice(0, lastRollback)) {
          if (event.kind === 'worker-end') {
            const deliveryId = key('delivery', threadId, String(event.id));
            const prior = this.store.suite.getInboxItem(deliveryId);
            if (prior && !prior.resolved)
              this.store.suite.updateInboxItem(deliveryId, {
                resolved: true,
                resolutionNote: '此回执属于回退之前的版本。',
              });
          }
          if (event.kind === 'gate' && event.data.passed === true) {
            const memoryId = key('gate', threadId, String(event.id));
            const memory = this.store.suite
              .listMemories()
              .find(m => m.id === memoryId);
            if (memory && !memory.summary.startsWith('已回退'))
              this.store.suite.updateMemory(memoryId, {
                summary: '已回退，此验收仅适用于历史提交。' + memory.summary,
                pinned: false,
              });
          }
        }
      }
      if (gate && gate.data.passed === true) {
        const memoryId = key('gate', thread.id, String(gate.id));
        if (!this.store.suite.listMemories().some(m => m.id === memoryId))
          this.store.suite.createMemory({
            id: memoryId,
            sessionId: thread.sessionId,
            agentName: 'Harnessless Bot',
            vendorBrand: 'master',
            kind: 'checkpoint',
            title: '验收通过 · ' + title,
            summary:
              '来源 ' +
              threadId +
              '，' +
              String(gate.data.command) +
              '，提交 ' +
              String(gate.data.commitSha),
            pinned: false,
          });
      }
      this.saved(source, thread.sessionId, revision, id);
    });
  }
}
