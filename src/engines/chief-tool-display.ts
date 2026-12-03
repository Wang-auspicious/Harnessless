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

export function chiefToolOutput(result: unknown): string | undefined {
  if (Array.isArray(result)) {
    const rows = result.slice(0, 32).flatMap(entry => {
      if (!entry || typeof entry !== 'object') return [];
      const label = chiefToolTarget(entry);
      if (!label) return [];
      const meta = [entry.branch, entry.status].filter(
        v => typeof v === 'string' && v,
      );
      return [[label, ...meta].join(' · ')];
    });
    return rows.join('\n') || undefined;
  }
  if (!result || typeof result !== 'object') return undefined;
  const record = result as Record<string, unknown>;
  const selected: Record<string, string | boolean | number> = {};
  for (const key of [
    'title',
    'name',
    'repoId',
    'threadId',
    'id',
    'branch',
    'status',
    'totalFiles',
    'verifyCommand',
    'passed',
    'exitCode',
    'reason',
    'error',
  ]) {
    const value = record[key];
    if (typeof value === 'string') selected[key] = value.slice(0, 500);
    else if (typeof value === 'boolean' || typeof value === 'number')
      selected[key] = value;
  }
  return Object.keys(selected).length
    ? JSON.stringify(selected, null, 2)
    : undefined;
}
