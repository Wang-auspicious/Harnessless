/**
 * HTTP REST Router for the Harnessless Software-Engineering Workspace Suite.
 * Mounted inside `handleV4Route` so all 7 Accordee-inspired SE modules share
 * the exact same server, SQLite WAL database, and authentication surface.
 */

import type {IncomingMessage, ServerResponse} from 'node:http';
import type {WorkspaceSuiteEngine} from '../orchestration/workspace-suite-engine.ts';
import type {
  DashboardPerspectiveId,
  DashboardViewLayout,
  EngineeringTaskPriority,
  EngineeringTaskRecord,
  EngineeringTaskStatus,
  InboxCategory,
  InboxSeverity,
  MeetingAgendaItem,
  MeetingKind,
  MeetingParticipant,
  MeetingStatus,
  MemoryKind,
  NoteKind,
  VendorBrandId,
  WhiteboardElement,
  WhiteboardEmbeddedEntity,
  WhiteboardTemplate,
  WorkflowStep,
  WorkflowTriggerType,
  WorkspaceThemePrefs,
} from '../../shared/workspace-suite-types.ts';
import type {ForgeStore} from '../persistence/database.ts';

export interface SuiteRouteHelpers {
  readonly readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  readonly sendJson: (
    res: ServerResponse,
    status: number,
    payload: unknown,
  ) => void;
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function strOpt(o: Record<string, unknown>, k: string): string | undefined {
  const v = o[k];
  return typeof v === 'string' ? v : undefined;
}

function boolOpt(o: Record<string, unknown>, k: string): boolean | undefined {
  const v = o[k];
  return typeof v === 'boolean' ? v : undefined;
}

function validMeetingWindow(start?: string, end?: string): boolean {
  return (
    (start === undefined || Number.isFinite(Date.parse(start))) &&
    (end === undefined || Number.isFinite(Date.parse(end))) &&
    (start === undefined ||
      end === undefined ||
      Date.parse(start) < Date.parse(end))
  );
}

export async function handleWorkspaceSuiteRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  store: ForgeStore,
  engine: WorkspaceSuiteEngine,
  helpers: SuiteRouteHelpers,
): Promise<boolean> {
  const path = url.pathname;
  const method = req.method ?? 'GET';

  /* ----------------------------- 1. Dashboard ---------------------------- */
  if (method === 'GET' && path === '/api/v4/dashboard/layout') {
    helpers.sendJson(res, 200, {layouts: store.suite.listDashboardLayouts()});
    return true;
  }

  if (method === 'PUT' && path === '/api/v4/dashboard/layout') {
    const body = asObj(await helpers.readJsonBody(req));
    const viewId = (strOpt(body, 'viewId') ??
      'overview') as DashboardPerspectiveId;
    const title = strOpt(body, 'title') ?? viewId;
    const widgets = Array.isArray(body.widgets)
      ? (body.widgets as DashboardViewLayout['widgets'])
      : [];
    const saved = store.suite.saveDashboardLayout({
      viewId,
      title,
      widgets,
      updatedAt: new Date().toISOString(),
    });
    helpers.sendJson(res, 200, {
      layout: saved,
      layouts: store.suite.listDashboardLayouts(),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/dashboard/layout/reset') {
    helpers.sendJson(res, 200, {layouts: store.suite.resetDashboardLayouts()});
    return true;
  }

  if (method === 'GET' && path === '/api/v4/dashboard/metrics') {
    const metrics = await engine.computeDashboardMetrics();
    helpers.sendJson(res, 200, {metrics});
    return true;
  }

  /* ------------------------------ 2. Meetings ---------------------------- */
  if (method === 'GET' && path === '/api/v4/meetings') {
    helpers.sendJson(res, 200, {meetings: store.suite.listMeetings()});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/meetings') {
    const body = asObj(await helpers.readJsonBody(req));
    const title = strOpt(body, 'title')?.trim();
    if (!title) {
      helpers.sendJson(res, 400, {error: 'Meeting title is required.'});
      return true;
    }
    const start = strOpt(body, 'scheduledStart');
    const end = strOpt(body, 'scheduledEnd');
    if (!validMeetingWindow(start ?? new Date().toISOString(), end)) {
      helpers.sendJson(res, 400, {
        error: 'Meeting end must be after its start.',
      });
      return true;
    }
    const participants = Array.isArray(body.participants)
      ? (body.participants as MeetingParticipant[])
      : [
          {
            id: 'p-claude-default',
            displayName: 'Claude Architect',
            role: 'Architecture Lead',
            vendorBrand: 'anthropic' as VendorBrandId,
            cliId: 'claude',
            modelLabel: 'claude-sonnet-4.5',
          },
          {
            id: 'p-codex-default',
            displayName: 'Codex Implementer',
            role: 'Implementation',
            vendorBrand: 'codex' as VendorBrandId,
            cliId: 'codex',
            modelLabel: 'gpt-5.3-codex',
          },
          {
            id: 'p-pi-default',
            displayName: 'Pi · DeepSeek Critic',
            role: 'Reviewer',
            vendorBrand: 'deepseek' as VendorBrandId,
            cliId: 'pi',
            modelLabel: 'pi · opencode-go/deepseek-v4.1-flash',
          },
        ];
    const meeting = store.suite.createMeeting({
      sessionId: strOpt(body, 'sessionId') ?? null,
      title,
      kind: (strOpt(body, 'kind') ?? 'architecture_review') as MeetingKind,
      status: (strOpt(body, 'status') ?? 'live') as MeetingStatus,
      scheduledStart: start,
      scheduledEnd: end,
      repoLabel: strOpt(body, 'repoLabel') ?? '',
      participants,
      agenda: Array.isArray(body.agenda)
        ? (body.agenda as MeetingAgendaItem[])
        : [],
    });
    helpers.sendJson(res, 201, {meeting});
    return true;
  }

  const mtgDetailMatch = /^\/api\/v4\/meetings\/([^/]+)$/.exec(path);
  if (mtgDetailMatch) {
    const id = decodeURIComponent(mtgDetailMatch[1]!);
    if (method === 'GET') {
      const detail = engine.getMeetingDetail(id);
      if (!detail) {
        helpers.sendJson(res, 404, {error: 'Meeting not found'});
        return true;
      }
      helpers.sendJson(res, 200, detail);
      return true;
    }
    if (method === 'PATCH') {
      const body = asObj(await helpers.readJsonBody(req));
      const current = engine.getMeetingDetail(id);
      if (!current) {
        helpers.sendJson(res, 404, {error: 'Meeting not found'});
        return true;
      }
      const start = strOpt(body, 'scheduledStart');
      const end = strOpt(body, 'scheduledEnd');
      if (
        !validMeetingWindow(
          start ?? current.meeting.scheduledStart,
          end ?? current.meeting.scheduledEnd,
        )
      ) {
        helpers.sendJson(res, 400, {
          error: 'Meeting end must be after its start.',
        });
        return true;
      }
      const updated = store.suite.updateMeeting(id, {
        title: strOpt(body, 'title'),
        status: strOpt(body, 'status') as MeetingStatus | undefined,
        scheduledStart: start,
        scheduledEnd: end,
        agenda: Array.isArray(body.agenda)
          ? (body.agenda as MeetingAgendaItem[])
          : undefined,
        participants: Array.isArray(body.participants)
          ? (body.participants as MeetingParticipant[])
          : undefined,
        summaryMarkdown: strOpt(body, 'summaryMarkdown'),
      });
      if (!updated) {
        helpers.sendJson(res, 404, {error: 'Meeting not found'});
        return true;
      }
      helpers.sendJson(res, 200, {meeting: updated});
      return true;
    }
    if (method === 'DELETE') {
      helpers.sendJson(res, 200, {deleted: store.suite.deleteMeeting(id)});
      return true;
    }
  }

  const mtgTurnMatch = /^\/api\/v4\/meetings\/([^/]+)\/turns$/.exec(path);
  if (mtgTurnMatch && method === 'POST') {
    const id = decodeURIComponent(mtgTurnMatch[1]!);
    const body = asObj(await helpers.readJsonBody(req));
    const content = strOpt(body, 'content')?.trim();
    if (!content) {
      helpers.sendJson(res, 400, {error: 'Turn content is required.'});
      return true;
    }
    const kind = strOpt(body, 'kind') ?? 'human';
    if (kind !== 'human' && kind !== 'decision') {
      helpers.sendJson(res, 400, {
        error: 'Only human discussion and recorded decisions can be posted.',
      });
      return true;
    }
    const meeting = store.suite.getMeetingDetail(id)?.meeting;
    if (!meeting || meeting.status === 'ended') {
      helpers.sendJson(res, meeting ? 409 : 404, {
        error: meeting ? 'Meeting has ended.' : 'Meeting not found.',
      });
      return true;
    }
    const turn = store.suite.appendMeetingTurn({
      meetingId: id,
      speakerId: strOpt(body, 'speakerId') ?? 'human-eng',
      speakerName: strOpt(body, 'speakerName') ?? 'Engineer',
      speakerRole: strOpt(body, 'speakerRole') ?? 'Tech Lead',
      vendorBrand: 'human',
      modelLabel: 'Human',
      kind,
      content,
      mentionedAgents: Array.isArray(body.mentionedAgents)
        ? (body.mentionedAgents as string[])
        : [],
    });
    const detail = engine.getMeetingDetail(id);
    helpers.sendJson(res, 201, {turn, detail});
    return true;
  }

  const mtgRoundMatch = /^\/api\/v4\/meetings\/([^/]+)\/run-round$/.exec(path);
  if (mtgRoundMatch && method === 'POST') {
    const id = decodeURIComponent(mtgRoundMatch[1]!);
    const body = asObj(await helpers.readJsonBody(req));
    const result = await engine.runMeetingRound(id, {
      prompt: strOpt(body, 'prompt'),
      targetSpeakerId: strOpt(body, 'targetSpeakerId'),
      useLiveCli: boolOpt(body, 'useLiveCli'),
    });
    helpers.sendJson(res, 200, result);
    return true;
  }

  const mtgDistillMatch = /^\/api\/v4\/meetings\/([^/]+)\/distill$/.exec(path);
  if (mtgDistillMatch && method === 'POST') {
    const id = decodeURIComponent(mtgDistillMatch[1]!);
    const result = engine.distillMeetingOutputs(id);
    helpers.sendJson(res, 200, result);
    return true;
  }

  /* ---------------------------- 3. Whiteboards --------------------------- */
  if (method === 'GET' && path === '/api/v4/whiteboards') {
    helpers.sendJson(res, 200, {whiteboards: store.suite.listWhiteboards()});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/whiteboards') {
    const body = asObj(await helpers.readJsonBody(req));
    const title = strOpt(body, 'title')?.trim();
    if (!title) {
      helpers.sendJson(res, 400, {error: 'Whiteboard title is required.'});
      return true;
    }
    const wb = store.suite.createWhiteboard({
      sessionId: strOpt(body, 'sessionId') ?? null,
      title,
      template: (strOpt(body, 'template') ??
        'architecture') as WhiteboardTemplate,
      summary: strOpt(body, 'summary') ?? '',
      collaborators: Array.isArray(body.collaborators)
        ? (body.collaborators as VendorBrandId[])
        : ['anthropic', 'codex', 'pi'],
      elements: Array.isArray(body.elements)
        ? (body.elements as WhiteboardElement[])
        : [],
      embeddedEntities: Array.isArray(body.embeddedEntities)
        ? (body.embeddedEntities as WhiteboardEmbeddedEntity[])
        : [],
      excalidrawJson: strOpt(body, 'excalidrawJson') ?? null,
    });
    helpers.sendJson(res, 201, {whiteboard: wb});
    return true;
  }

  const wbMatch = /^\/api\/v4\/whiteboards\/([^/]+)$/.exec(path);
  if (wbMatch) {
    const id = decodeURIComponent(wbMatch[1]!);
    if (method === 'GET') {
      const wb = store.suite.getWhiteboard(id);
      if (!wb) {
        helpers.sendJson(res, 404, {error: 'Whiteboard not found'});
        return true;
      }
      helpers.sendJson(res, 200, {whiteboard: wb});
      return true;
    }
    if (method === 'PATCH') {
      const body = asObj(await helpers.readJsonBody(req));
      const expectedUpdatedAt = strOpt(body, 'expectedUpdatedAt');
      if (expectedUpdatedAt !== undefined) {
        const current = store.suite.getWhiteboard(id);
        if (!current) {
          helpers.sendJson(res, 404, {error: 'Whiteboard not found'});
          return true;
        }
        if (current.updatedAt !== expectedUpdatedAt) {
          helpers.sendJson(res, 409, {
            error: 'Whiteboard changed since it was read.',
          });
          return true;
        }
      }
      const updated = store.suite.updateWhiteboard(id, {
        title: strOpt(body, 'title'),
        summary: strOpt(body, 'summary'),
        collaborators: Array.isArray(body.collaborators)
          ? (body.collaborators as VendorBrandId[])
          : undefined,
        elements: Array.isArray(body.elements)
          ? (body.elements as WhiteboardElement[])
          : undefined,
        embeddedEntities: Array.isArray(body.embeddedEntities)
          ? (body.embeddedEntities as WhiteboardEmbeddedEntity[])
          : undefined,
        excalidrawJson:
          body.excalidrawJson === null ? null : strOpt(body, 'excalidrawJson'),
      });
      if (!updated) {
        helpers.sendJson(res, 404, {error: 'Whiteboard not found'});
        return true;
      }
      helpers.sendJson(res, 200, {whiteboard: updated});
      return true;
    }
    if (method === 'DELETE') {
      helpers.sendJson(res, 200, {deleted: store.suite.deleteWhiteboard(id)});
      return true;
    }
  }

  /* ------------------------- 4. Notes & Documents ------------------------ */
  if (method === 'GET' && path === '/api/v4/notes') {
    const kind = url.searchParams.get('kind') as NoteKind | null;
    const q = url.searchParams.get('q') ?? undefined;
    helpers.sendJson(res, 200, {
      notes: store.suite.listNotes({kind: kind ?? undefined, q}),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/notes') {
    const body = asObj(await helpers.readJsonBody(req));
    const title = strOpt(body, 'title')?.trim();
    if (!title) {
      helpers.sendJson(res, 400, {error: 'Note title is required.'});
      return true;
    }
    const note = store.suite.createNote({
      sessionId: strOpt(body, 'sessionId') ?? null,
      meetingId: strOpt(body, 'meetingId') ?? null,
      kind: (strOpt(body, 'kind') ?? 'manual') as NoteKind,
      docFormat: (strOpt(body, 'docFormat') ?? 'markdown') as
        'markdown' | 'spec' | 'pdf' | 'sheet' | 'diagram',
      title,
      contentMarkdown: strOpt(body, 'contentMarkdown') ?? '',
      authorName: strOpt(body, 'authorName') ?? 'Engineer',
      vendorBrand: (strOpt(body, 'vendorBrand') ?? 'human') as VendorBrandId,
      workflowLabel: strOpt(body, 'workflowLabel') ?? 'Harnessless',
      tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
      pinned: boolOpt(body, 'pinned') ?? false,
    });
    helpers.sendJson(res, 201, {note});
    return true;
  }

  const noteMatch = /^\/api\/v4\/notes\/([^/]+)$/.exec(path);
  if (noteMatch) {
    const id = decodeURIComponent(noteMatch[1]!);
    if (method === 'PATCH') {
      const body = asObj(await helpers.readJsonBody(req));
      const updated = store.suite.updateNote(id, {
        title: strOpt(body, 'title'),
        contentMarkdown: strOpt(body, 'contentMarkdown'),
        kind: strOpt(body, 'kind') as NoteKind | undefined,
        tags: Array.isArray(body.tags) ? (body.tags as string[]) : undefined,
        pinned: boolOpt(body, 'pinned'),
        workflowLabel: strOpt(body, 'workflowLabel'),
      });
      if (!updated) {
        helpers.sendJson(res, 404, {error: 'Note not found'});
        return true;
      }
      helpers.sendJson(res, 200, {note: updated});
      return true;
    }
    if (method === 'DELETE') {
      helpers.sendJson(res, 200, {deleted: store.suite.deleteNote(id)});
      return true;
    }
  }

  /* ------------------------- 5. Engineering Tasks ------------------------ */
  if (method === 'GET' && path === '/api/v4/tasks') {
    helpers.sendJson(res, 200, {
      tasks: store.suite.listTasks(),
      projects: engine.listTaskProjects(),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/tasks') {
    const body = asObj(await helpers.readJsonBody(req));
    const title = strOpt(body, 'title')?.trim();
    if (!title) {
      helpers.sendJson(res, 400, {error: 'Task title is required.'});
      return true;
    }
    const task = engine.createTask({
      sessionId: strOpt(body, 'sessionId') ?? null,
      title,
      description: strOpt(body, 'description') ?? '',
      status: (strOpt(body, 'status') ?? 'open') as EngineeringTaskStatus,
      priority: (strOpt(body, 'priority') ??
        'medium') as EngineeringTaskPriority,
      assigneeName: strOpt(body, 'assigneeName'),
      assigneeVendor: strOpt(body, 'assigneeVendor') as
        VendorBrandId | undefined,
      linkedEntityType: (strOpt(body, 'linkedEntityType') ??
        null) as EngineeringTaskRecord['linkedEntityType'],
      linkedEntityId: strOpt(body, 'linkedEntityId') ?? null,
      linkedEntityLabel: strOpt(body, 'linkedEntityLabel') ?? '',
      dueLabel: strOpt(body, 'dueLabel') ?? 'This week',
    });
    helpers.sendJson(res, 201, {task});
    return true;
  }

  const taskDispatchMatch = /^\/api\/v4\/tasks\/([^/]+)\/dispatch$/.exec(path);
  if (taskDispatchMatch && method === 'POST') {
    const id = decodeURIComponent(taskDispatchMatch[1]!);
    const body = asObj(await helpers.readJsonBody(req));
    const rawScope = body['fileScope'];
    if (
      !Array.isArray(rawScope) ||
      rawScope.length > 4 ||
      !rawScope.every(path => typeof path === 'string')
    ) {
      helpers.sendJson(res, 400, {
        error: 'Provide one to four exact repository-relative file paths.',
      });
      return true;
    }
    const task = await engine.dispatchTask(id, {
      expectedRunId: strOpt(body, 'expectedRunId') ?? null,
      sessionId: strOpt(body, 'sessionId'),
      repoId: strOpt(body, 'repoId'),
      fileScope: rawScope,
      language: body['language'] === 'en' ? 'en' : 'zh-CN',
    });
    helpers.sendJson(res, 200, {task});
    return true;
  }

  const taskContextMatch = /^\/api\/v4\/tasks\/([^/]+)\/context$/.exec(path);
  if (taskContextMatch && method === 'PATCH') {
    const body = asObj(await helpers.readJsonBody(req));
    const paths = body['authorizedPaths'];
    if (
      !Array.isArray(paths) ||
      !paths.every(path => typeof path === 'string')
    ) {
      helpers.sendJson(res, 400, {
        error: 'Expected exact repository-relative file paths.',
      });
      return true;
    }
    const task = engine.overrideTaskContext(
      decodeURIComponent(taskContextMatch[1]!),
      strOpt(body, 'sessionId') ?? '',
      paths,
    );
    helpers.sendJson(res, 200, {task});
    return true;
  }

  const taskArtifactMatch = /^\/api\/v4\/tasks\/([^/]+)\/artifact$/.exec(path);
  if (taskArtifactMatch && method === 'GET') {
    helpers.sendJson(
      res,
      200,
      await engine.getTaskArtifact(decodeURIComponent(taskArtifactMatch[1]!)),
    );
    return true;
  }

  const taskMatch = /^\/api\/v4\/tasks\/([^/]+)$/.exec(path);
  if (taskMatch) {
    const id = decodeURIComponent(taskMatch[1]!);
    if (method === 'PATCH') {
      const body = asObj(await helpers.readJsonBody(req));
      const updated = store.suite.updateTask(id, {
        title: strOpt(body, 'title'),
        description: strOpt(body, 'description'),
        status: strOpt(body, 'status') as EngineeringTaskStatus | undefined,
        priority: strOpt(body, 'priority') as
          EngineeringTaskPriority | undefined,
        assigneeName: strOpt(body, 'assigneeName'),
        assigneeVendor: strOpt(body, 'assigneeVendor') as
          VendorBrandId | undefined,
        dueLabel: strOpt(body, 'dueLabel'),
      });
      if (!updated) {
        helpers.sendJson(res, 404, {error: 'Task not found'});
        return true;
      }
      helpers.sendJson(res, 200, {task: updated});
      return true;
    }
    if (method === 'DELETE') {
      helpers.sendJson(res, 200, {deleted: store.suite.deleteTask(id)});
      return true;
    }
  }

  /* ----------------------- 6. Automation Workflows ----------------------- */
  if (method === 'GET' && path === '/api/v4/workflows') {
    helpers.sendJson(res, 200, {
      workflows: store.suite.listWorkflows(),
      runs: store.suite.listWorkflowRuns(),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/workflows') {
    const body = asObj(await helpers.readJsonBody(req));
    const name = strOpt(body, 'name')?.trim();
    if (!name) {
      helpers.sendJson(res, 400, {error: 'Workflow name is required.'});
      return true;
    }
    const wf = store.suite.createWorkflow({
      name,
      description: strOpt(body, 'description') ?? '',
      triggerType: (strOpt(body, 'triggerType') ??
        'pr_changed') as WorkflowTriggerType,
      triggerExpr: strOpt(body, 'triggerExpr') ?? 'github.pull_request.opened',
      scheduleLabel: strOpt(body, 'scheduleLabel') ?? 'When it happens',
      steps: Array.isArray(body.steps)
        ? (body.steps as WorkflowStep[])
        : [
            {
              kind: 'notify_inbox',
              label: 'Notify Engineering Inbox',
              vendorBrand: 'pi',
            },
          ],
      enabled: boolOpt(body, 'enabled') ?? true,
    });
    helpers.sendJson(res, 201, {workflow: wf});
    return true;
  }

  const wfTriggerMatch = /^\/api\/v4\/workflows\/([^/]+)\/trigger$/.exec(path);
  if (wfTriggerMatch && method === 'POST') {
    const id = decodeURIComponent(wfTriggerMatch[1]!);
    const body = asObj(await helpers.readJsonBody(req));
    const run = engine.triggerWorkflow(
      id,
      strOpt(body, 'triggerSource') ?? 'manual',
    );
    helpers.sendJson(res, 200, {
      run,
      workflow: store.suite.getWorkflow(id),
      runs: store.suite.listWorkflowRuns(id),
    });
    return true;
  }

  const wfRunsMatch = /^\/api\/v4\/workflows\/([^/]+)\/runs$/.exec(path);
  if (wfRunsMatch && method === 'GET') {
    const id = decodeURIComponent(wfRunsMatch[1]!);
    helpers.sendJson(res, 200, {runs: store.suite.listWorkflowRuns(id)});
    return true;
  }

  const wfMatch = /^\/api\/v4\/workflows\/([^/]+)$/.exec(path);
  if (wfMatch) {
    const id = decodeURIComponent(wfMatch[1]!);
    if (method === 'PATCH') {
      const body = asObj(await helpers.readJsonBody(req));
      const updated = store.suite.updateWorkflow(id, {
        name: strOpt(body, 'name'),
        description: strOpt(body, 'description'),
        triggerExpr: strOpt(body, 'triggerExpr'),
        scheduleLabel: strOpt(body, 'scheduleLabel'),
        enabled: boolOpt(body, 'enabled'),
      });
      if (!updated) {
        helpers.sendJson(res, 404, {error: 'Workflow not found'});
        return true;
      }
      helpers.sendJson(res, 200, {workflow: updated});
      return true;
    }
    if (method === 'DELETE') {
      helpers.sendJson(res, 200, {deleted: store.suite.deleteWorkflow(id)});
      return true;
    }
  }

  /* ------------------------------- 7. Inbox ------------------------------ */
  if (method === 'GET' && path === '/api/v4/inbox') {
    const category = url.searchParams.get('category') as InboxCategory | null;
    helpers.sendJson(res, 200, {
      items: store.suite.listInbox(category ?? undefined),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/inbox') {
    const body = asObj(await helpers.readJsonBody(req));
    const title = strOpt(body, 'title')?.trim();
    if (!title) {
      helpers.sendJson(res, 400, {error: 'Inbox item title is required.'});
      return true;
    }
    const item = store.suite.createInboxItem({
      category: (strOpt(body, 'category') ?? 'approvals') as InboxCategory,
      severity: (strOpt(body, 'severity') ?? 'normal') as InboxSeverity,
      title,
      body: strOpt(body, 'body') ?? '',
      sourceLabel: strOpt(body, 'sourceLabel') ?? 'Harnessless',
      vendorBrand: (strOpt(body, 'vendorBrand') ?? 'pi') as VendorBrandId,
    });
    helpers.sendJson(res, 201, {item});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/inbox/mark-all-read') {
    helpers.sendJson(res, 200, {marked: store.suite.markAllInboxRead()});
    return true;
  }

  const inbTaskMatch = /^\/api\/v4\/inbox\/([^/]+)\/escalate-task$/.exec(path);
  if (inbTaskMatch && method === 'POST') {
    const id = decodeURIComponent(inbTaskMatch[1]!);
    helpers.sendJson(res, 200, engine.escalateInboxToTask(id));
    return true;
  }

  const inbMtgMatch = /^\/api\/v4\/inbox\/([^/]+)\/escalate-meeting$/.exec(
    path,
  );
  if (inbMtgMatch && method === 'POST') {
    const id = decodeURIComponent(inbMtgMatch[1]!);
    helpers.sendJson(res, 200, engine.escalateInboxToMeeting(id));
    return true;
  }

  const inbMatch = /^\/api\/v4\/inbox\/([^/]+)$/.exec(path);
  if (inbMatch && method === 'PATCH') {
    const id = decodeURIComponent(inbMatch[1]!);
    const body = asObj(await helpers.readJsonBody(req));
    const updated = store.suite.updateInboxItem(id, {
      read: boolOpt(body, 'read'),
      resolved: boolOpt(body, 'resolved'),
      resolutionNote: strOpt(body, 'resolutionNote'),
    });
    if (!updated) {
      helpers.sendJson(res, 404, {error: 'Inbox item not found'});
      return true;
    }
    helpers.sendJson(res, 200, {item: updated});
    return true;
  }

  /* ------------------------------ 8. Messages ---------------------------- */
  if (method === 'GET' && path === '/api/v4/messages') {
    helpers.sendJson(res, 200, {threads: store.suite.listMessageThreads()});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/messages') {
    const body = asObj(await helpers.readJsonBody(req));
    const title = strOpt(body, 'title')?.trim();
    if (!title) {
      helpers.sendJson(res, 400, {error: 'Thread title is required.'});
      return true;
    }
    const content = strOpt(body, 'content')?.trim();
    const thread = store.suite.createMessageThread({
      title,
      channelTag: strOpt(body, 'channelTag') ?? 'engineering',
      workflowLabel: strOpt(body, 'workflowLabel') ?? 'Harnessless',
      specLabel: strOpt(body, 'specLabel') ?? 'Spec IR',
      participants: Array.isArray(body.participants)
        ? (body.participants as VendorBrandId[])
        : ['anthropic', 'codex'],
      initialMessage: content
        ? {
            authorName: 'Engineer',
            authorKind: 'human',
            vendorBrand: 'human',
            content,
          }
        : undefined,
    });
    helpers.sendJson(res, 201, {thread});
    return true;
  }

  const msgDraftMatch = /^\/api\/v4\/messages\/([^/]+)\/ai-draft$/.exec(path);
  if (msgDraftMatch && method === 'POST') {
    const id = decodeURIComponent(msgDraftMatch[1]!);
    helpers.sendJson(res, 200, {draft: engine.draftAiReplyForThread(id)});
    return true;
  }

  const msgReplyMatch = /^\/api\/v4\/messages\/([^/]+)\/reply$/.exec(path);
  if (msgReplyMatch && method === 'POST') {
    const id = decodeURIComponent(msgReplyMatch[1]!);
    const body = asObj(await helpers.readJsonBody(req));
    const content = strOpt(body, 'content')?.trim();
    if (!content) {
      helpers.sendJson(res, 400, {error: 'Reply content is required.'});
      return true;
    }
    const message = store.suite.appendMessageToThread(id, {
      authorName: strOpt(body, 'authorName') ?? 'Engineer',
      authorKind: (strOpt(body, 'authorKind') ?? 'human') as 'human' | 'agent',
      vendorBrand: (strOpt(body, 'vendorBrand') ?? 'human') as VendorBrandId,
      modelLabel: strOpt(body, 'modelLabel') ?? 'Human',
      content,
    });
    helpers.sendJson(res, 201, {
      message,
      detail: store.suite.getMessageThreadDetail(id),
    });
    return true;
  }

  const msgToTaskMatch = /^\/api\/v4\/messages\/([^/]+)\/to-task$/.exec(path);
  if (msgToTaskMatch && method === 'POST') {
    const id = decodeURIComponent(msgToTaskMatch[1]!);
    const detail = store.suite.getMessageThreadDetail(id);
    if (!detail) {
      helpers.sendJson(res, 404, {error: 'Thread not found'});
      return true;
    }
    const task = engine.createTask({
      title: `Follow-up: ${detail.thread.title}`,
      description: detail.messages.at(-1)?.content ?? detail.thread.lastPreview,
      status: 'open',
      priority: 'high',
      linkedEntityType: 'message',
      sessionId: detail.thread.sessionId,
      linkedEntityId: detail.thread.id,
      linkedEntityLabel: detail.thread.specLabel || 'Messages',
    });
    helpers.sendJson(res, 201, {task});
    return true;
  }

  const msgToMtgMatch = /^\/api\/v4\/messages\/([^/]+)\/to-meeting$/.exec(path);
  if (msgToMtgMatch && method === 'POST') {
    const id = decodeURIComponent(msgToMtgMatch[1]!);
    const detail = store.suite.getMessageThreadDetail(id);
    if (!detail) {
      helpers.sendJson(res, 404, {error: 'Thread not found'});
      return true;
    }
    const meeting = store.suite.createMeeting({
      title: `Sync: ${detail.thread.title}`,
      kind: 'architecture_review',
      status: 'live',
      participants: [
        {
          id: 'mp-1',
          displayName: 'Claude Architect',
          role: 'Architecture Lead',
          vendorBrand: 'anthropic',
          cliId: 'claude',
          modelLabel: 'claude-sonnet-4.5',
        },
        {
          id: 'mp-2',
          displayName: 'OpenAI Codex',
          role: 'Implementation',
          vendorBrand: 'codex',
          cliId: 'codex',
          modelLabel: 'gpt-5.3-codex',
        },
      ],
      agenda: [{id: 'ag-msg-1', title: detail.thread.title, done: false}],
    });
    helpers.sendJson(res, 201, {meeting});
    return true;
  }

  const msgDetailMatch = /^\/api\/v4\/messages\/([^/]+)$/.exec(path);
  if (msgDetailMatch && method === 'GET') {
    const id = decodeURIComponent(msgDetailMatch[1]!);
    const detail = store.suite.getMessageThreadDetail(id);
    if (!detail) {
      helpers.sendJson(res, 404, {error: 'Thread not found'});
      return true;
    }
    helpers.sendJson(res, 200, detail);
    return true;
  }

  /* ------------------------------ 9. Memories ---------------------------- */
  if (method === 'GET' && path === '/api/v4/memories') {
    const vendorBrand = url.searchParams.get('vendor') ?? undefined;
    const kind =
      (url.searchParams.get('kind') as MemoryKind | null) ?? undefined;
    const q = url.searchParams.get('q') ?? undefined;
    helpers.sendJson(res, 200, {
      memories: store.suite.listMemories({vendorBrand, kind, q}),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/v4/memories') {
    const body = asObj(await helpers.readJsonBody(req));
    const title = strOpt(body, 'title')?.trim();
    if (!title) {
      helpers.sendJson(res, 400, {error: 'Memory title is required.'});
      return true;
    }
    const memory = store.suite.createMemory({
      agentName: strOpt(body, 'agentName') ?? 'Claude Architect',
      vendorBrand: (strOpt(body, 'vendorBrand') ??
        'anthropic') as VendorBrandId,
      kind: (strOpt(body, 'kind') ?? 'rule') as MemoryKind,
      title,
      summary: strOpt(body, 'summary') ?? '',
      pinned: boolOpt(body, 'pinned') ?? false,
    });
    helpers.sendJson(res, 201, {memory});
    return true;
  }

  if (method === 'POST' && path === '/api/v4/memories/prune') {
    helpers.sendJson(res, 200, {pruned: store.suite.pruneUnpinnedMemories()});
    return true;
  }

  const memMatch = /^\/api\/v4\/memories\/([^/]+)$/.exec(path);
  if (memMatch) {
    const id = decodeURIComponent(memMatch[1]!);
    if (method === 'PATCH') {
      const body = asObj(await helpers.readJsonBody(req));
      const updated = store.suite.updateMemory(id, {
        pinned: boolOpt(body, 'pinned'),
        title: strOpt(body, 'title'),
        summary: strOpt(body, 'summary'),
      });
      if (!updated) {
        helpers.sendJson(res, 404, {error: 'Memory not found'});
        return true;
      }
      helpers.sendJson(res, 200, {memory: updated});
      return true;
    }
    if (method === 'DELETE') {
      helpers.sendJson(res, 200, {deleted: store.suite.deleteMemory(id)});
      return true;
    }
  }

  /* ---------------------------- 10. App Library -------------------------- */
  if (method === 'GET' && path === '/api/v4/apps') {
    helpers.sendJson(res, 200, {apps: store.suite.listApps()});
    return true;
  }

  const appMatch = /^\/api\/v4\/apps\/([^/]+)$/.exec(path);
  if (appMatch && method === 'PATCH') {
    const id = decodeURIComponent(appMatch[1]!);
    const body = asObj(await helpers.readJsonBody(req));
    const updated = store.suite.updateApp(id, {
      connected: boolOpt(body, 'connected'),
      configSummary: strOpt(body, 'configSummary'),
      statusText: strOpt(body, 'statusText'),
    });
    if (!updated) {
      helpers.sendJson(res, 404, {error: 'App not found'});
      return true;
    }
    helpers.sendJson(res, 200, {app: updated});
    return true;
  }

  /* ------------------------------ 11. Themes ----------------------------- */
  if (method === 'GET' && path === '/api/v4/theme') {
    helpers.sendJson(res, 200, {theme: store.suite.getThemePrefs()});
    return true;
  }

  if (method === 'PUT' && path === '/api/v4/theme') {
    const body = asObj(await helpers.readJsonBody(req));
    const saved = store.suite.saveThemePrefs({
      appearance: strOpt(body, 'appearance') as
        WorkspaceThemePrefs['appearance'] | undefined,
      accent: strOpt(body, 'accent') as
        WorkspaceThemePrefs['accent'] | undefined,
      density: strOpt(body, 'density') as
        WorkspaceThemePrefs['density'] | undefined,
    });
    helpers.sendJson(res, 200, {theme: saved});
    return true;
  }

  return false;
}
