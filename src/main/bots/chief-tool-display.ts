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
  'title',
  'name',
  'repoId',
  'threadId',
  'id',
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

function publicationSummary(value: unknown): string | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('files' in value) ||
    !('publishedAt' in value)
  )
    return;
  const files = compactStringList(value.files, 16);
  if (files && typeof value.publishedAt === 'string')
    return `Published to project at ${value.publishedAt}: ${files.join(', ')}`;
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
  const selected: Record<string, unknown> = {};
  const publication = publicationSummary(record.lastDraftPublication);
  if (publication) selected.lastDraftPublication = publication;
  for (const key of PRIMITIVE_OUTPUT_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      selected[key] = value.slice(0, 800);
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      selected[key] = value;
    }
  }

  for (const listKey of [
    'changedFiles',
    'untrackedFiles',
    'outOfScopeFiles',
    'frozenFilesTouched',
    'testCommandsRun',
  ] as const) {
    const list = compactStringList(record[listKey], 16);
    if (list) selected[listKey] = list;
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
