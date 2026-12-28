import {isSafeRelativeFilePath} from '../spec-workflow/scoped-file-path.ts';
import {isPublicTool} from '../../shared/tool-identifier.ts';
import type {PostAttachment} from '../../shared/v4-types.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import type {TurnToolObservation} from '../session/native-session-runner.ts';

export function chiefToolReceipt(
  id: string,
  tools: readonly TurnToolObservation[],
  summary: string | undefined,
  isEn: boolean,
): PostAttachment[] {
  const visible = tools.filter(note => isPublicTool(note.tool));
  if (!visible.length && !summary) {
    return [];
  }
  return [
    {
      id,
      reasoningSummary: summary,
      kind: 'tool_trace',
      title: isEn ? 'Tool receipts' : '工具执行回执',
      traceMode: 'compact',
      traceStatus: 'done',
      traceSteps: visible.map((note, index) => ({
        id: note.callId ?? `${id}-step-${index}`,
        kind: 'tool',
        label: note.tool,
        status: note.ok ? 'done' : 'failed',
        target: note.target,
        detail:
          note.ok || note.tool === 'qa_acceptance_run'
            ? (note.displayOutput ?? note.result)
            : note.result,
      })),
    },
  ];
}

// Project only fields that belong in a conversation receipt. Tool arguments also carry authorization.
export function chiefToolTarget(args: Record<string, unknown>) {
  for (const key of [
    'title',
    'path',
    'filePath',
    'name',
    'repoId',
    'threadId',
  ]) {
    const value = args[key];
    if (typeof value === 'string' && value.trim())
      return value.trim().slice(0, 180);
  }
  return undefined;
}

const PRIMITIVE_OUTPUT_KEYS = [
  'ok',
  'blocked',
  'pausedDraft',
  'stage',
  'gateOutcome',
  'workflowId',
  'consistencySummary',
  'openBlockingCount',
  'taskId',
  'reviewer',
  'compiledCount',
  'mode',
  'title',
  'name',
  'repoId',
  'threadId',
  'threadKind',
  'id',
  'botId',
  'botName',
  'homeGroupId',
  'groupId',
  'messageId',
  'cliId',
  'model',
  'modelLabel',
  'actualModelLabel',
  'cwd',
  'awake',
  'durationMs',
  'toolCallsCount',
  'branch',
  'status',
  'verdict',
  'healthy',
  'totalFiles',
  'totalEvents',
  'returnedEvents',
  'entryCount',
  'toolCallCount',
  'failedToolCount',
  'changedFilesCount',
  'testCommandsRunCount',
  'hasNewCommits',
  'diffStat',
  'verifyCommand',
  'passed',
  'exitCode',
  'reply',
  'lastSummary',
  'summary',
  'note',
  'nextAction',
  'canAutoContinue',
  'escalationSummary',
  'recommendedNextAction',
  'asyncDispatched',
  'reason',
  'error',
] as const;

function compactStringList(value: unknown, limit = 16): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const items = value
    .filter(
      (item): item is string =>
        typeof item === 'string' && item.trim().length > 0,
    )
    .slice(0, limit)
    .map(item => item.trim().slice(0, 200));
  return items.length > 0 ? items : undefined;
}

function publishedDocument(value: unknown) {
  if (
    !value ||
    typeof value !== 'object' ||
    !('files' in value) ||
    !('publishedAt' in value) ||
    typeof value.publishedAt !== 'string'
  )
    return;
  const files = compactStringList(value.files);
  if (!files) return;
  return {
    files,
    publishedAt: value.publishedAt,
    workflowId:
      'workflowId' in value && typeof value.workflowId === 'string'
        ? value.workflowId
        : undefined,
  };
}

function publicationSummary(value: unknown): string | undefined {
  const doc = publishedDocument(value);
  if (doc)
    return `Published to project at ${doc.publishedAt}: ${doc.files.join(', ')}`;
}

export function settledWorkflowResult(
  result: PromiseSettledResult<unknown>,
  tool: string,
  en: boolean,
  currentHandoff?: RequirementSpecWorkflow,
):
  | {summary: string; workflowId?: string; reply?: string; stop?: boolean}
  | undefined {
  const writer = ['thread_spawn', 'thread_resume', 'thread_steer'].includes(
    tool,
  );
  if (result.status === 'rejected') {
    if (writer || tool === 'bot_message') {
      const message =
        result.reason instanceof Error ? result.reason.message : '';
      const codes = [
        ...new Set(
          message.match(/^[A-Z][A-Z_]{2,48}(?: S\d+\.\d+)?(?=\s|:|$)/gm),
        ),
      ].slice(0, 6);
      return {
        stop: /\b(?:SOURCE_CONFLICT|MANUAL_DIAGNOSIS|repeated_error_fingerprint)\b/.test(
          message,
        ),
        summary: [
          tool,
          en
            ? 'Call failed. Check the original receipt.'
            : '调用失败，请核对原回执。',
          ...codes,
        ].join(' · '),
      };
    }
    if (tool === 'spec_workflow_run')
      return {
        summary: en
          ? 'Workflow operation failed. Check its status.'
          : '流程操作失败，请核对最新状态。',
      };
    return;
  }
  const value = result.value;
  if (!value || typeof value !== 'object') return;
  if (
    tool === 'spec_workflow_run' &&
    'status' in value &&
    value.status === 'handed_off'
  ) {
    const wf = currentHandoff;
    if (
      !wf?.freezeManifest ||
      !wf.humanConfirmed ||
      wf.status !== 'handed_off' ||
      !('ok' in value) ||
      value.ok !== true ||
      !('workflowId' in value) ||
      value.workflowId !== wf.id ||
      !('changeId' in value) ||
      value.changeId !== wf.changeId ||
      !('taskIds' in value) ||
      !Array.isArray(value.taskIds) ||
      !('taskBindings' in value) ||
      !Array.isArray(value.taskBindings) ||
      !('handedOffTaskCount' in value) ||
      value.handedOffTaskCount !== wf.handedOffTaskIds.length
    )
      return;
    const ids = value.taskIds;
    const bindings = value.taskBindings;
    const {frozenAt} = wf.freezeManifest;
    if (
      !ids.length ||
      ids.length !== wf.handedOffTaskIds.length ||
      new Set(ids).size !== ids.length ||
      bindings.length !== ids.length ||
      wf.taskBindings?.length !== ids.length ||
      !wf.taskBindings.every(
        (b, i) =>
          b.frozenAt === frozenAt &&
          wf.handedOffTaskIds[i] === b.taskId &&
          ids[i] === b.taskId &&
          bindings[i]?.taskId === b.taskId &&
          bindings[i]?.code === b.code &&
          bindings[i]?.frozenAt === frozenAt,
      )
    )
      return;
    return {
      workflowId: wf.id,
      summary:
        (en
          ? 'Frozen tasks handed off. Use these existing bindings. '
          : '已完成冻结任务交接，请使用现有绑定。') +
        JSON.stringify(wf.taskBindings.map(b => [b.code, b.taskId])),
    };
  }
  if (tool === 'bot_message') {
    if (!('status' in value) || !('mode' in value) || value.mode !== 'sync')
      return;
    if (value.status !== 'completed' || !('ok' in value) || value.ok !== true)
      return {
        summary: en
          ? 'The Bot did not complete its reply.'
          : 'Bot 未能完成本次回复。',
      };
    if (
      !('reply' in value) ||
      typeof value.reply !== 'string' ||
      !value.reply.trim()
    )
      return;
    return {
      summary: en
        ? 'The Bot replied. This consultation does not grant approval.'
        : '已收到 Bot 的咨询回复，尚需按工作流独立评审。',
      reply: value.reply.trim().slice(0, 2400),
    };
  }
  if (
    writer &&
    (('blocked' in value && value.blocked === true) ||
      ('status' in value &&
        (value.status === 'paused' || value.status === 'failed')))
  ) {
    const decision = 'decision' in value && value.decision;
    const repeated =
      decision &&
      typeof decision === 'object' &&
      'reasonCodes' in decision &&
      Array.isArray(decision.reasonCodes) &&
      decision.reasonCodes.includes('repeated_error_fingerprint');
    return {
      stop: true,
      summary: repeated
        ? en
          ? 'Dispatch paused before any worker started. Check the repeated failure with an independent reviewer (repeated_error_fingerprint).'
          : '相同错误重复出现，派工已暂停，本次未启动执行者。请核对独立诊断结果（repeated_error_fingerprint）。'
        : en
          ? 'The original task is blocked. Inspect its state before any further dispatch.'
          : '原任务已暂停或失败，须核对阻塞原因，不能重复派工。',
    };
  }
  if (writer && 'draftPublication' in value) {
    const doc = publishedDocument(value.draftPublication);
    if (doc?.workflowId)
      return {
        workflowId: doc.workflowId,
        summary: (en ? 'Files written: ' : '已写入 ') + doc.files.join(', '),
      };
  }
  if (
    tool === 'spec_workflow_run' &&
    'stage' in value &&
    value.stage === 'independent_review' &&
    'workflowId' in value &&
    typeof value.workflowId === 'string' &&
    'gateOutcome' in value
  ) {
    const passed =
      value.gateOutcome === 'approved' && 'ok' in value && value.ok === true;
    if (passed)
      return {
        workflowId: value.workflowId,
        summary: en ? 'Review passed.' : '评审已通过。',
      };
    return {
      workflowId: value.workflowId,
      summary: en
        ? 'Review has outstanding findings.'
        : '评审仍有未解决的事项。',
    };
  }
}

function publishedFiles(record: Record<string, unknown>) {
  const files = record.generated;
  if (
    record.scope !== 'local-source' ||
    record.passed !== true ||
    record.exitCode !== 0 ||
    !files ||
    typeof files !== 'object' ||
    Array.isArray(files)
  )
    return;
  return compactStringList(
    Object.keys(files).filter(file => isSafeRelativeFilePath(file)),
  );
}

export function chiefToolOutput(result: unknown): string | undefined {
  if (Array.isArray(result)) {
    const rows = result.slice(0, 32).flatMap(entry => {
      if (!entry || typeof entry !== 'object') return [];
      const rec = entry as Record<string, unknown>;
      const id =
        typeof rec.threadId === 'string' && rec.threadId.trim()
          ? rec.threadId.trim()
          : typeof rec.id === 'string' && rec.id.trim()
            ? rec.id.trim()
            : '';
      const label = chiefToolTarget(rec);
      if (!label && !id) return [];
      const prefix =
        id && label && id !== label ? `[${id}] ${label}` : label || `[${id}]`;
      const meta = [rec.botId, rec.branch, rec.status]
        .filter(
          (v): v is string => typeof v === 'string' && v.trim().length > 0,
        )
        .map(v => v.trim());
      const summary =
        typeof rec.lastSummary === 'string' && rec.lastSummary.trim()
          ? rec.lastSummary.trim().replace(/\s+/g, ' ').slice(0, 120)
          : '';
      return [
        [prefix, ...meta, summary, publicationSummary(rec.lastDraftPublication)]
          .filter(Boolean)
          .join(' · '),
      ];
    });
    return rows.join('\n') || undefined;
  }
  if (!result || typeof result !== 'object') return undefined;
  const record = result as Record<string, unknown>;
  if (record.mode === 'measure' && Array.isArray(record.measurements)) {
    const lines = record.measurements.slice(0, 100).flatMap(item => {
      const check = item?.check;
      if (typeof check?.file !== 'string') return [];
      const field = check.column
        ? ' · ' + String(check.column).slice(0, 80)
        : '';
      const name = check.file.split(/[\\/]/).at(-1).slice(0, 120);
      const value = (x: unknown) =>
        Array.isArray(x)
          ? x
              .filter(v => typeof v === 'string')
              .join(', ')
              .slice(0, 150)
          : typeof x === 'number'
            ? String(x)
            : '—';
      const measure =
        item.decision === 'BLOCKED' ? '未能读取' : '实测 ' + value(item.actual);
      if (check.expected === undefined) return [name + field + ' · ' + measure];
      return [
        (item.decision === 'PASS' ? '通过' : '需核对') +
          ' · ' +
          name +
          field +
          ' · 要求 ' +
          value(check.expected) +
          '，' +
          measure,
      ];
    });
    if (lines.length) return lines.join('\n').slice(0, 8000);
  }
  const selected: Record<string, unknown> = {};
  for (const field of ['assignments', 'handoff'] as const) {
    const rows = record[field];
    if (!Array.isArray(rows)) continue;
    selected[field] = rows.slice(0, 16).flatMap(row => {
      if (!row || typeof row !== 'object') return [];
      const entry: Record<string, unknown> = {};
      for (const key of [
        'workflowId',
        'task',
        'code',
        'threadId',
        'status',
        'check',
        'error',
        'tool',
        'blocked',
        'passed',
        'exitCode',
        'submitted',
        'reused',
      ]) {
        const value: unknown = row[key];
        if (typeof value === 'string') entry[key] = value.slice(0, 350);
        if (typeof value === 'number' || typeof value === 'boolean')
          entry[key] = value;
      }
      const files = publishedFiles(row);
      if (files) entry.publishedFiles = files;
      const waiting = compactStringList(row.waitingFor);
      if (waiting) entry.waitingFor = waiting;
      return Object.keys(entry).length ? [entry] : [];
    });
  }
  const files = publishedFiles(record);
  if (files) selected.publishedFiles = files;
  const publication = publicationSummary(
    record.draftPublication ?? record.lastDraftPublication,
  );
  if (publication) selected.lastDraftPublication = publication;
  for (const key of PRIMITIVE_OUTPUT_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      const limit = key === 'reply' || key === 'lastSummary' ? 4000 : 800;
      selected[key] = value.slice(0, limit);
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      selected[key] = value;
    }
  }

  for (const listKey of [
    'wokenBotIds',
    'memberBotIds',
    'changedFiles',
    'untrackedFiles',
    'outOfScopeFiles',
    'frozenFilesTouched',
    'testCommandsRun',
    'pendingNodes',
  ] as const) {
    const list = compactStringList(record[listKey], 16);
    if (list) selected[listKey] = list;
  }

  if (Array.isArray(record.replies) && record.replies.length > 0) {
    const replies = record.replies.slice(0, 12).flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const r = item as Record<string, unknown>;
      return [
        {
          ...(typeof r.botId === 'string' ? {botId: r.botId} : {}),
          ...(typeof r.botName === 'string' ? {botName: r.botName} : {}),
          ...(typeof r.status === 'string' ? {status: r.status} : {}),
          ...(typeof r.reply === 'string' && r.reply.trim()
            ? {reply: r.reply.trim().slice(0, 3000)}
            : {}),
          ...(typeof r.toolCallsCount === 'number'
            ? {toolCallsCount: r.toolCallsCount}
            : {}),
          ...(typeof r.durationMs === 'number'
            ? {durationMs: r.durationMs}
            : {}),
        },
      ];
    });
    if (replies.length > 0) selected.replies = replies;
  }

  if (Array.isArray(record.messages) && record.messages.length > 0) {
    const messages = record.messages.slice(0, 12).flatMap(item => {
      if (!item || typeof item !== 'object') return [];
      const m = item as Record<string, unknown>;
      return [
        {
          ...(typeof m.id === 'string' ? {id: m.id} : {}),
          ...(typeof m.from === 'string'
            ? {from: m.from}
            : typeof m.fromHandle === 'string'
              ? {from: m.fromHandle}
              : {}),
          ...(typeof m.to === 'string' ? {to: m.to} : {}),
          ...(typeof m.type === 'string' ? {type: m.type} : {}),
          ...(typeof m.subject === 'string'
            ? {subject: m.subject.slice(0, 200)}
            : {}),
          ...(typeof m.body === 'string'
            ? {body: m.body.slice(0, 2000)}
            : typeof m.content === 'string'
              ? {body: m.content.slice(0, 2000)}
              : {}),
          ...(typeof m.createdAt === 'string' ? {createdAt: m.createdAt} : {}),
        },
      ];
    });
    if (messages.length > 0) selected.messages = messages;
  }

  if (Array.isArray(record.entries)) {
    selected.entryCount = record.entries.length;
    const formatted: string[] = [];
    let derivedSummary = '';
    for (const item of record.entries) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const kind = typeof e.kind === 'string' ? e.kind : 'event';
      const sum = typeof e.summary === 'string' ? e.summary.trim() : '';
      const tool = typeof e.toolName === 'string' ? e.toolName : '';
      const line = [kind, tool, sum].filter(Boolean).join(': ').slice(0, 200);
      if (line) formatted.push(line);
      if (
        sum &&
        (kind === 'assistant-message' ||
          kind === 'worker-end' ||
          kind === 'worker-failed')
      ) {
        derivedSummary = sum.slice(0, 400);
      }
    }
    if (!selected.lastSummary && derivedSummary) {
      selected.lastSummary = derivedSummary;
    }
    if (formatted.length > 0) {
      selected.tail = formatted.slice(-6);
    }
  }

  if (Array.isArray(record.signals) && record.signals.length > 0) {
    const issues = record.signals.slice(0, 8).flatMap(sig => {
      if (!sig || typeof sig !== 'object') return [];
      const s = sig as Record<string, unknown>;
      const code = typeof s.code === 'string' ? s.code : 'ISSUE';
      const ev = typeof s.evidence === 'string' ? s.evidence.trim() : '';
      return [`${code}${ev ? `: ${ev.slice(0, 180)}` : ''}`];
    });
    if (issues.length > 0) selected.issues = issues;
  }

  if (Array.isArray(record.issues) && !selected.issues) {
    const issues = compactStringList(record.issues, 8);
    if (issues) selected.issues = issues;
  }

  if (
    Array.isArray(record.nativeSessionTail) &&
    record.nativeSessionTail.length > 0
  ) {
    const tail = compactStringList(record.nativeSessionTail.slice(-3), 3);
    if (tail) selected.nativeSessionTail = tail;
  }

  return Object.keys(selected).length
    ? JSON.stringify(selected, null, 2)
    : undefined;
}
