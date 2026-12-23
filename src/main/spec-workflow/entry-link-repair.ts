import {posix} from 'node:path';
import type {EntryLinkRepair} from '../../shared/quality-acceptance.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {
  authorizeCodingRetry,
  codingBudget,
  frozenDispatch,
} from '../orchestration/coding-budget.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {
  boundTaskExecution,
  integrationState,
  type FrozenExecution,
  type IntegrationCheckpoint,
} from './frozen-execution.ts';
import {publicationCurrent} from './frozen-publication.ts';
import {pageElements} from './inline-script-check.ts';
import {readLocalSource} from './local-task-files.ts';

interface Grant {
  via: 'trusted-window';
  at: string;
  scope: EntryLinkRepair;
}

function grantKey(owner: string) {
  return 'entry-link:' + owner;
}

export function entryLinkProposal(
  store: ForgeStore,
  session: string,
  project: string,
  plan: FrozenExecution,
) {
  const {db} = store;
  const repo = store.getRepository(project);
  if (
    !repo ||
    !plan.taskTest ||
    plan.initial ||
    plan.task.owner !== 'core-builder'
  )
    return;
  const {latest, done, checkpoints} = integrationState(
    store,
    project,
    session,
    plan,
    repo.verifyCommandRevision ?? 0,
    repo.verifyCommand,
  );
  if (
    !latest?.workspace?.complete ||
    latest.entryLink ||
    done.has(plan.task.id) ||
    !plan.task.deps.includes(latest.code) ||
    checkpoints.filter(cp => cp.code === latest.code).length >= 3
  )
    return;
  const parent = plan.rows.find(row => row.id === latest.code);
  if (
    parent?.owner !== 'core-builder' ||
    !parent.scope?.includes('index.html') ||
    !latest.taskTest
  )
    return;
  const owner = frozenDispatch(
    db,
    session,
    project,
    plan.workflowId,
    latest.taskId,
  );
  const child = frozenDispatch(
    db,
    session,
    project,
    plan.workflowId,
    plan.taskId,
  );
  if (
    owner &&
    child &&
    authorizedEntryLink(store, session, String(owner.id), latest)
      ?.dispatchId === child.dispatch
  )
    return 'authorized' as const;
  if (
    !owner ||
    !child ||
    owner.task_status !== 'completed' ||
    owner.status !== 'completed' ||
    child.task_status !== 'failed' ||
    child.status !== 'failed' ||
    owner.fingerprint !== plan.fingerprint ||
    child.fingerprint !== plan.fingerprint ||
    codingBudget(db, String(owner.task))?.reason ||
    boundTaskExecution(store, session, latest)?.receipt?.commitSha !==
      latest.commit
  )
    return;
  const block = db
    .prepare(
      `SELECT t.error FROM chief_threads t JOIN chief_threads o ON o.session_id=t.session_id AND o.channel_id=t.channel_id
       JOIN orch_coding_budget b ON b.dispatch=t.dispatch_id
     WHERE t.id=? AND o.id=? AND o.status='ready' AND t.status='failed' AND t.base_commit=?
       AND b.failure='blocked' AND b.grant_reason IS NULL
       AND NOT EXISTS(SELECT 1 FROM orch_coding_budget p WHERE p.task=b.task AND p.candidate IS NOT NULL)
       AND NOT EXISTS(SELECT 1 FROM chief_thread_events e WHERE e.thread_id=t.id AND e.kind IN ('worker-end','frozen-integration'))`,
    )
    .get(child.id!, owner.id!, latest.commit);
  if (
    !block ||
    !String(block.error).includes('SCOPE_CONFLICT') ||
    !latest.workspace.files['index.html'] ||
    !publicationCurrent(repo.localPath, latest.workspace)
  )
    return;
  const html = readLocalSource(repo.localPath, 'index.html');
  if (!html) return;
  const scripts = [...pageElements(html)].filter(
    e =>
      e.tagName === 'script' &&
      e.attrs.some(a => a.name === 'type' && a.value === 'module'),
  );
  const entry =
    scripts.length === 1 &&
    scripts[0]?.attrs.find(a => a.name === 'src')?.value.replace(/^\.\//, '');
  if (
    !entry ||
    entry.length > 240 ||
    !parent.scope.includes(entry) ||
    !latest.workspace.files[entry] ||
    !String(block.error).includes(entry) ||
    !/^(?:[\w-]+\/)*[\w-]+\.m?js$/.test(entry)
  )
    return;
  const source = readLocalSource(repo.localPath, entry);
  const modules = plan.task.scope?.filter(
    f =>
      !/^tests?\//.test(f) && !/\.(?:test|spec)\./.test(f) && /\.m?js$/.test(f),
  );
  if (
    !source ||
    !modules?.length ||
    modules.some(
      file =>
        posix.dirname(file) !== posix.dirname(entry) ||
        !/^[\w-]+\.m?js$/.test(posix.basename(file)) ||
        source.includes(posix.basename(file)) ||
        latest.workspace?.files[file] ||
        readLocalSource(repo.localPath, file) !== null,
    )
  )
    return;
  const scope = {
    ownerCode: latest.code,
    ownerThreadId: String(owner.id),
    ownerDispatchId: String(owner.dispatch),
    code: plan.task.id,
    threadId: String(child.id),
    dispatchId: String(child.dispatch),
    taskId: String(child.task),
    base: latest.commit,
    entry,
    modules,
  };
  const digest = sha256Canonical([
    session,
    project,
    plan.workflowId,
    plan.fingerprint,
    scope,
  ]);
  return {...scope, digest};
}

export function grantEntryLink(store: ForgeStore, scope: EntryLinkRepair) {
  const key = grantKey(scope.ownerThreadId);
  if (store.getMeta<Grant>(key)?.scope.digest === scope.digest) return false;
  store.setMeta(key, {
    via: 'trusted-window',
    at: new Date().toISOString(),
    scope,
  } satisfies Grant);
  return true;
}

export function authorizedEntryLink(
  store: ForgeStore,
  session: string,
  owner: string,
  cp: IntegrationCheckpoint,
) {
  const grant = store.getMeta<Grant>(grantKey(owner));
  if (grant?.via !== 'trusted-window') return;
  const {scope} = grant;
  if (
    scope.ownerThreadId !== owner ||
    scope.base !== cp.commit ||
    scope.ownerCode !== cp.code
  )
    return;
  const row = store.db
    .prepare(
      `SELECT o.repo_id FROM chief_threads o JOIN orch_dispatches d ON d.id=o.dispatch_id AND d.task_id=o.orca_task_id
       JOIN chief_threads t ON t.repo_id=o.repo_id AND t.session_id=o.session_id AND t.channel_id=o.channel_id
       JOIN orch_coding_budget b ON b.dispatch=t.dispatch_id AND b.task=t.orca_task_id
     WHERE o.id=? AND o.session_id=? AND t.id=? AND t.dispatch_id=? AND t.status='failed' AND t.base_commit=?
       AND b.task=? AND b.failure='blocked' AND b.grant_reason IS NULL AND b.workflow=? AND b.fingerprint=?
       AND ((d.id=? AND d.status='completed') OR (d.retry_of_dispatch_id=? AND d.status='dispatched'
         AND EXISTS (SELECT 1 FROM chief_thread_events e WHERE e.thread_id=o.id AND e.kind='node-repair'
             AND json_extract(e.data_json,'$.dispatchId')=d.id AND json_extract(e.data_json,'$.entryLink')=?)))`,
    )
    .get(
      owner,
      session,
      scope.threadId,
      scope.dispatchId,
      scope.base,
      scope.taskId,
      cp.workflowId,
      cp.fingerprint,
      scope.ownerDispatchId,
      scope.ownerDispatchId,
      scope.digest,
    );
  const {digest, ...details} = scope;
  if (
    row &&
    digest ===
      sha256Canonical([
        session,
        row.repo_id,
        cp.workflowId,
        cp.fingerprint,
        details,
      ])
  )
    return scope;
}

export function releaseLinkedTask(
  store: ForgeStore,
  session: string,
  scope: EntryLinkRepair,
) {
  const grant = store.getMeta<Grant>(grantKey(scope.ownerThreadId));
  if (
    grant?.scope.digest !== scope.digest ||
    !authorizeCodingRetry(
      store.db,
      session,
      scope.taskId,
      scope.dispatchId,
      JSON.stringify({
        via: grant.via,
        at: grant.at,
        kind: 'entry-link',
        entry: scope.entry,
        digest: scope.digest,
      }),
    )
  )
    throw Error('入口授权或原任务已变化，请重新核对。');
}

export function linkedContinuation(
  store: ForgeStore,
  threadId: string,
  latest?: IntegrationCheckpoint,
) {
  const scope = latest?.entryLink;
  if (!scope || threadId !== scope.threadId || latest.base !== scope.base)
    return;
  const row = store.db
    .prepare(
      `SELECT b.grant_detail FROM chief_threads t JOIN orch_coding_budget b ON b.task=t.orca_task_id
       JOIN orch_dispatches d ON d.id=t.dispatch_id AND d.task_id=b.task
       JOIN chief_threads o ON o.repo_id=t.repo_id AND o.session_id=t.session_id AND o.channel_id=t.channel_id
       JOIN orch_dispatches p ON p.id=o.dispatch_id AND p.task_id=o.orca_task_id
     WHERE t.id=? AND b.dispatch=? AND b.grant_reason='progress' AND b.workflow=? AND b.fingerprint=?
       AND ((d.id=b.dispatch AND d.status='failed') OR (d.retry_of_dispatch_id=b.dispatch AND d.status='dispatched'))
       AND o.id=? AND p.status='completed' AND p.retry_of_dispatch_id=?`,
    )
    .get(
      threadId,
      scope.dispatchId,
      latest.workflowId,
      latest.fingerprint,
      scope.ownerThreadId,
      scope.ownerDispatchId,
    );
  if (
    row &&
    typeof row.grant_detail === 'string' &&
    row.grant_detail.startsWith('{')
  ) {
    const grant = JSON.parse(row.grant_detail);
    if (
      grant.kind === 'entry-link' &&
      grant.via === 'trusted-window' &&
      grant.digest === scope.digest &&
      grant.entry === scope.entry
    )
      return scope;
  }
}

export function entryLinkStatement(scope: EntryLinkRepair) {
  const imports = scope.modules.map(
    file => "import('./" + posix.basename(file) + "')",
  );
  return 'await Promise.allSettled([' + imports.join(', ') + ']);';
}
