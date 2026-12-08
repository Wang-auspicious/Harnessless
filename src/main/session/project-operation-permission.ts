import {randomUUID} from 'node:crypto';
import {realpathSync, statSync} from 'node:fs';
import {isAbsolute, relative} from 'node:path';
import {isBotInboxConversation} from '../../shared/bot-chat.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {MasterSession} from '../../shared/v4-types.ts';

type Args = Record<string, unknown>;
export interface ProjectHostPermission {
  autonomous(tool: string, args: Args): boolean;
  confirmed(tool: string, args: Args): void;
}

interface Grant {
  readonly revision: string;
  readonly root: string;
  readonly directoryId: string;
  readonly expiresAt: number;
}

export function projectDirectoryIdentity(
  store: ForgeStore,
  session: MasterSession,
) {
  if (session.sessionKind !== 'workspace' || isBotInboxConversation(session.id))
    return null;
  const path = store.getRepository(session.repoId)?.localPath;
  if (!path || !isAbsolute(path) || !isAbsolute(session.workspacePath))
    return null;
  try {
    const root = realpathSync.native(path);
    if (relative(root, realpathSync.native(session.workspacePath))) return null;
    const st = statSync(root, {bigint: true});
    if (!st.isDirectory() || !st.ino) return null;
    return {root, directoryId: st.dev + '/' + st.ino};
  } catch {
    return null;
  }
}

export function projectPermission(
  store: ForgeStore,
  session: MasterSession,
  action: 'view' | 'grant' | 'revoke' = 'view',
) {
  const key = 'project-host-control-v1:' + session.repoId;
  if (action === 'revoke')
    store.setMeta(key, {revision: randomUUID(), expiresAt: 0});
  const current = projectDirectoryIdentity(store, session);
  if (!current) return null;
  if (action === 'grant')
    store.setMeta(key, {
      ...current,
      revision: randomUUID(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    });
  const grant = store.getMeta<Grant>(key);
  return grant &&
    grant.root === current.root &&
    grant.directoryId === current.directoryId &&
    grant.expiresAt > Date.now()
    ? grant
    : null;
}

export function projectControlOperation(
  tool: string,
  args: Args,
  session: MasterSession,
): boolean {
  const only = (...keys: string[]) =>
    Object.keys(args).every(k => keys.includes(k));
  switch (tool) {
    case 'workspace_list_projects':
      return only();
    case 'repo_inspect':
      return (
        only() ||
        (args.view === 'summary' &&
          args.repoId === session.repoId &&
          only('repoId', 'view'))
      );
    case 'thread_list_status':
      return (
        only('sessionId') &&
        (args.sessionId === undefined || args.sessionId === session.id)
      );
    case 'thread_mailbox_check':
      return only('limit', 'claim') && args.claim !== true;
    case 'thread_read_report':
      return (
        only('dispatchId', 'offset') && typeof args.dispatchId === 'string'
      );
    case 'thread_spawn':
      return (
        only(
          'repoId',
          'sessionId',
          'title',
          'goal',
          'threadKind',
          'botId',
          'autoStart',
          'discussionOnly',
          'priority',
          'slot',
          'mode',
          'targetFiles',
        ) &&
        (args.mode === undefined || args.mode === 'single_worker') &&
        args.repoId === session.repoId &&
        (args.sessionId === undefined || args.sessionId === session.id) &&
        (args.autoStart === false || args.discussionOnly === true) &&
        ['bot_task', 'research', 'conversation'].includes(
          String(args.threadKind),
        ) &&
        (args.targetFiles === undefined ||
          (Array.isArray(args.targetFiles) && !args.targetFiles.length)) &&
        [
          'pm-analyst',
          'architect-lead',
          'qa-visual-verifier',
          'independent-critic',
        ].includes(String(args.botId))
      );
    default:
      return false;
  }
}

export function turnHostPermission(
  store: ForgeStore,
  session: MasterSession,
  singleProject: boolean,
  existingDraft?: (changeId: string) => boolean,
  statusOnlyReadsRecords?: (workflowId?: string, changeId?: string) => boolean,
  explicitFreezeTarget?: string,
) {
  const receipts: {
    key: string;
    revision: string | undefined;
    expires: number;
  }[] = [];
  function key(tool: string, args: Args) {
    return JSON.stringify([tool, args], (_k, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          )
        : v,
    );
  }
  const grant = () =>
    singleProject ? projectPermission(store, session) : null;
  const approvalContext = () => {
    const directory = projectDirectoryIdentity(store, session);
    const revision = store.getMeta<{revision: string}>(
      'project-host-control-v1:' + session.repoId,
    )?.revision;
    return JSON.stringify([
      directory?.root,
      directory?.directoryId,
      revision,
      grant()?.revision,
    ]);
  };
  const autonomous = (tool: string, args: Args) =>
    tool === 'plan_update' ||
    tool === 'decision_ask' ||
    (Boolean(grant()) &&
      (projectControlOperation(tool, args, session) ||
        (tool === 'spec_workflow_run' &&
          args.action === 'freeze' &&
          explicitFreezeTarget !== undefined &&
          args.workflowId === explicitFreezeTarget &&
          Object.keys(args).every(k => k === 'action' || k === 'workflowId')) ||
        (tool === 'spec_workflow_run' &&
          args.action === 'status' &&
          Object.keys(args).every(k =>
            ['action', 'workflowId', 'changeId'].includes(k),
          ) &&
          (args.workflowId === undefined ||
            typeof args.workflowId === 'string') &&
          (args.changeId === undefined || typeof args.changeId === 'string') &&
          statusOnlyReadsRecords?.(args.workflowId, args.changeId) === true) ||
        (tool === 'spec_workflow_run' &&
          args.action === 'ground' &&
          typeof args.changeId === 'string' &&
          Object.keys(args).every(k =>
            ['action', 'changeId', 'rawRequest'].includes(k),
          ) &&
          existingDraft?.(args.changeId) === true)));
  return {
    autonomous,
    approvalContext,
    confirmed(tool: string, args: Args) {
      receipts.push({
        key: key(tool, args),
        revision: approvalContext(),
        expires: Date.now() + 90_000,
      });
    },
    consume(tool: string, args: Args) {
      if (autonomous(tool, args)) return true;
      const target = key(tool, args);
      const revision = approvalContext();
      const index = receipts.findIndex(
        r =>
          r.key === target && r.revision === revision && r.expires > Date.now(),
      );
      if (index < 0) return false;
      receipts.splice(index, 1);
      return true;
    },
  };
}
