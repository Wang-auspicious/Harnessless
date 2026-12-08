import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {validateOpenSpecDocumentContent} from './openspec-write-guard.ts';

export function draftDocumentWorkflow(
  workflows: readonly Pick<
    RequirementSpecWorkflow,
    'id' | 'changeId' | 'status' | 'freezeManifest'
  >[],
  paths: readonly string[],
) {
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

export function checkDraftDocument(path: string, text: string) {
  const type = draftDocumentType(path);
  return validateOpenSpecDocumentContent(text, type).errors.map(
    message => path + ' · ' + message,
  );
}

export function draftDocumentType(path: string) {
  return path.includes('/tasks/')
    ? 'tasks'
    : path.split('/').at(-1)?.replace(/\.md$/, '');
}
