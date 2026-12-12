import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {
  extractFrontmatterMap,
  validateOpenSpecDocumentContent,
} from './openspec-write-guard.ts';

export function draftDocumentWorkflow<
  W extends Pick<
    RequirementSpecWorkflow,
    'id' | 'changeId' | 'status' | 'freezeManifest'
  >,
>(workflows: readonly W[], paths: readonly string[]) {
  if (!paths.length) return undefined;
  return workflows.find(
    workflow =>
      !workflow.freezeManifest &&
      ['drafting', 'changes_requested'].includes(workflow.status) &&
      paths.every(path => {
        const prefix = 'docs/changes/' + workflow.changeId + '/';
        return (
          path.startsWith(prefix) &&
          /^(?:(?:proposal|prd|design|tasks|test)\.md|specs\/[a-zA-Z0-9_-]+\/spec\.md|tasks\/T(?!.*\.\.)[a-zA-Z0-9_.-]+\.md)$/.test(
            path.slice(prefix.length),
          )
        );
      }),
  );
}

export function draftAuthorScope(
  workflow: RequirementSpecWorkflow,
  bot: unknown,
  files: readonly string[],
) {
  const approved =
    workflow.reviewRounds
      .filter(r => r.reviewStage === 'spec' || r.reviewStage === 'full')
      .at(-1)?.outcome === 'approved';
  return files.every(file => {
    const path = file.slice(('docs/changes/' + workflow.changeId + '/').length);
    if (bot === 'qa-visual-verifier') return path === 'test.md';
    if (bot === 'architect-lead')
      return (
        path === 'design.md' ||
        path.startsWith('specs/') ||
        (approved && (path === 'tasks.md' || path.startsWith('tasks/')))
      );
    return (
      bot === 'pm-analyst' &&
      (workflow.triage?.tier === 'T1' ||
        path === 'proposal.md' ||
        path === 'prd.md' ||
        path === 'tasks.md' ||
        path.startsWith('tasks/'))
    );
  });
}

export function normalizeDraftHeader(text: string): string {
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(text);
  if (!match) return text;
  const keys = new Set<string>();
  let dependencyList = false;
  for (const line of match[2]!.split(/\r?\n/)) {
    if (!line.trim() || (dependencyList && /^\s+-\s+\S/.test(line))) continue;
    const field =
      /^\s*(id|project|description|type|version|status|owner|depends_on|updated_at):\s*(.*)$/.exec(
        line,
      );
    if (!field || keys.has(field[1]!)) return text;
    dependencyList = field[1] === 'depends_on' && !field[2];
    // Nested maps and block scalars need a real author's revision.
    if (!dependencyList && (!field[2] || /^[|>]/.test(field[2]))) return text;
    keys.add(field[1]!);
  }
  const header = match[2]!.replace(/^[ \t]+(?=[a-z_]+:)/gm, '');
  return match[1] + header + match[3] + text.slice(match[0].length);
}

export function checkDraftDocument(path: string, text: string) {
  const type = draftDocumentType(path);
  const errors = validateOpenSpecDocumentContent(text, type).errors;
  const status = extractFrontmatterMap(text)?.fields.status;
  return [
    ...errors,
    ...(status && status !== 'draft' ? ['草稿写入要求 status: draft。'] : []),
  ].map(message => path + ' · ' + message);
}

export function draftDocumentType(path: string) {
  return path.includes('/tasks/')
    ? 'tasks'
    : path.split('/').at(-1)?.replace(/\.md$/, '');
}
