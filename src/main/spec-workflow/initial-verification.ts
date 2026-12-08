import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';

export function plannedInitialTest(markdown: string, scope: readonly string[]) {
  const parsed = parseTasksMarkdown(markdown);
  if (parsed.errors.length || !scope.includes('package.json')) return undefined;
  const matches = parsed.tasks.filter(
    task =>
      task.scope?.length === scope.length &&
      scope.every(file => task.scope?.includes(file)),
  );
  if (matches.length !== 1) return undefined;
  const command = matches[0]?.verifyCommand ?? undefined;
  const test =
    /^node --test ([a-zA-Z0-9_/-]+(?:\.[a-zA-Z0-9_-]+)*\.test\.(?:mjs|cjs|js))$/.exec(
      command ?? '',
    )?.[1];
  return test && scope.includes(test) ? command : undefined;
}

export function initialPackageMatches(
  content: string | undefined,
  command: string,
) {
  try {
    const manifest = JSON.parse(content ?? '') as {
      scripts?: Record<string, string>;
    };
    return (
      !!manifest.scripts &&
      Object.keys(manifest.scripts).length === 1 &&
      manifest.scripts.test === command
    );
  } catch {
    return false;
  }
}
