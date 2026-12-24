import type {ForgeStore} from '../persistence/database.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import type {MasterSession} from '../../shared/v4-types.ts';
import {sha256Text} from '../core/canonical-json.ts';
import {workspacePathKey} from '../persistence/workspace-path.ts';

interface WorkflowScope {
  postId: string;
  startedAt: string;
  workflowId?: string;
  changeId?: string;
}
export function nativeWorkspaceKey(
  session: Pick<MasterSession, 'repoId' | 'id' | 'workspacePath'>,
  channelId: string,
  cwd: string,
  scope: WorkflowScope | null,
  hostToolsOnly: boolean,
) {
  return sha256Text(
    JSON.stringify([
      session.repoId,
      ...(scope ? [scope.postId] : []),
      workspacePathKey(session.workspacePath),
      workspacePathKey(cwd),
      ...(hostToolsOnly ? ['chief-host-tools-v1'] : []),
      session.id,
      channelId,
    ]),
  );
}

export function sessionWorkflowScope(store: ForgeStore, sessionId: string) {
  return store.getMeta<WorkflowScope>('workflow-scope:' + sessionId);
}
export function beginWorkflowScope(
  store: ForgeStore,
  sessionId: string,
  postId: string,
  text: string,
  restore?: RequirementSpecWorkflow,
) {
  const previous = sessionWorkflowScope(store, sessionId);
  if (previous?.postId === postId) return previous;
  if (
    !restore &&
    !/从零开始|全新(?:的)?独立项目|不(?:使用|继承)(?:任何)?(?:历史|已有)(?:项目|规格|工作流)|新建独立需求|start from scratch|new independent project/i.test(
      text,
    )
  )
    return previous;
  const scope: WorkflowScope = {postId, startedAt: new Date().toISOString()};
  if (restore) {
    scope.workflowId = restore.id;
    scope.changeId = restore.changeId;
  }
  store.setMeta('workflow-scope:' + sessionId, scope);
  return scope;
}
export function bindWorkflowScope(
  store: ForgeStore,
  sessionId: string,
  scope: WorkflowScope,
  workflow: RequirementSpecWorkflow,
) {
  if (sessionWorkflowScope(store, sessionId)?.postId !== scope.postId)
    throw Error('Workflow request superseded');
  store.setMeta('workflow-scope:' + sessionId, {
    ...scope,
    workflowId: workflow.id,
    changeId: workflow.changeId,
  });
}
export function inWorkflowScope(
  store: ForgeStore,
  sessionId: string,
  repoId: string,
) {
  const scope = sessionWorkflowScope(store, sessionId);
  return (w: RequirementSpecWorkflow) =>
    (!w.repoId || repoId === w.repoId) && (!scope || scope.workflowId === w.id);
}
