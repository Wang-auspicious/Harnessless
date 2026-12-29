import {realpathSync} from 'node:fs';
import type {DatabaseSync} from 'node:sqlite';
import {join, relative} from 'node:path';
import type {
  SessionJournalEntry,
  SessionTurnSnapshot,
} from '../../shared/session-journal-types.ts';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import type {ForgeRuntime} from '../daemon/runtime.ts';
import {
  worktreeBranchName,
  worktreeDirectoryName,
} from '../git/git-worktree.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';
import {projectId} from '../providers/native-usage.ts';
import {isSafeReapPid} from '../providers/process-tree-reap.ts';
import {
  draftAuthorScope,
  draftRestartDigest,
  draftWriterCeiling,
  reviewContent,
} from './draft-document-gate.ts';
import {requestedDelivery} from './user-input.ts';
import {availableWorkflow} from './spec-workflow-store.ts';
import {approvedSource} from './source-review.ts';
import {
  listChangePackageFiles,
  reviewDocuments,
} from './change-package-documents.ts';
import {bootstrapRequirements, scriptContract} from './initial-verification.ts';
import {sha256Canonical} from '../core/canonical-json.ts';
import {previousNativeSelection} from '../session/previous-native-selection.ts';

export const interruptedCheckout = '运行时中断，需重新核对工作树';

export function interruptedHandoff(
  runtime: Pick<ForgeRuntime, 'store' | 'master'>,
  wf: RequirementSpecWorkflow,
  turn: SessionTurnSnapshot,
  entries: readonly SessionJournalEntry[],
) {
  const {sessionId, channelId, sourcePostId} = turn;
  const manifest = wf.freezeManifest;
  const round = wf.reviewRounds.at(-1);
  const tasks = wf.taskBindings;
  const {db} = runtime.store;
  if (
    !manifest ||
    !wf.handedOffAt ||
    wf.handedOffAt < manifest.frozenAt ||
    !tasks?.length ||
    tasks.length !== wf.handedOffTaskIds.length ||
    new Set(wf.handedOffTaskIds).size !== tasks.length ||
    round?.reviewStage !== 'tasks_and_test' ||
    round.outcome !== 'approved' ||
    round.round !== manifest.reviewRound ||
    !round.panelComplete ||
    wf.userInput?.versions[0]?.messageId !== sourcePostId ||
    !previousNativeSelection(runtime.store, sessionId, channelId)
  )
    return false;
  const call = entries.findLast(
    e =>
      e.kind === 'tool_call' &&
      e.payload.tool === 'spec_workflow_run' &&
      (e.payload.input as {action?: string})?.action === 'freeze',
  );
  if (
    !call ||
    (call.payload.input as {workflowId?: string})?.workflowId !== wf.id ||
    call.status !== 'completed' ||
    call.payload.ok !== true ||
    call.updatedAt < wf.handedOffAt ||
    call.createdAt > manifest.frozenAt
  )
    return false;
  const after = entries.filter(e => e.seq > call.seq);
  const prompts = after.filter(e => e.kind === 'native_prompt');
  const answer = prompts[0];
  const prompt = answer?.payload.prompt as
    | import('../../shared/native-provider-prompt.ts').NativeProviderPrompt
    | undefined;
  if (
    prompts.length !== 1 ||
    answer?.status !== 'completed' ||
    answer.updatedAt > manifest.frozenAt ||
    answer.createdAt < call.createdAt ||
    prompt?.toolName !== 'spec_signoff' ||
    prompt.source !== 'host' ||
    prompt.sessionId !== sessionId ||
    !prompt.personOnly ||
    prompt.status !== 'answered' ||
    prompt.answeredBy !== 'person' ||
    prompt.decision !== 'allow' ||
    after.some(
      e =>
        e.kind === 'turn_completed' ||
        e.kind === 'turn_error' ||
        (e.kind === 'tool_call' &&
          (e.payload.tool !== 'spec_workflow_run' ||
            e.payload.ok !== true ||
            (e.payload.input as {action?: string})?.action !== 'status' ||
            (e.payload.input as {workflowId?: string})?.workflowId !== wf.id)),
    ) ||
    db
      .prepare(
        "SELECT 1 FROM v4_command_approvals WHERE session_id=? AND status='pending' LIMIT 1",
      )
      .get(sessionId)
  )
    return false;
  const idle = db.prepare(`SELECT 1 FROM v4_engineering_tasks
    WHERE id=? AND session_id=? AND linked_entity_type='change_spec' AND linked_entity_id=?
      AND status='open' AND dispatch_status='idle' AND dispatch_run_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM chief_threads WHERE orca_task_id=v4_engineering_tasks.id)
      AND NOT EXISTS (SELECT 1 FROM orch_coding_budget WHERE card=v4_engineering_tasks.id)`);
  if (
    !tasks.every(
      (task, i) =>
        task.frozenAt === manifest.frozenAt &&
        task.taskId === wf.handedOffTaskIds[i] &&
        idle.get(task.taskId, sessionId, wf.changeId),
    )
  )
    return false;
  const service = runtime.master.specWorkflows;
  if (!service.verifyFreezeIntegrity(wf.id).ok) return false;
  const current = service
    .frozenThreadTasks(wf.workspacePath, sessionId)
    .filter(t => t.workflowId === wf.id);
  return (
    current.length === tasks.length &&
    current.every(t =>
      tasks.some(b => b.taskId === t.taskId && b.code === t.code),
    )
  );
}

export function qaDraftHistory(db: DatabaseSync, repoId: string, key: string) {
  const match = `FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
    WHERE e.kind='qa-draft-rejected' AND t.repo_id=? AND json_extract(e.data_json,'$.key')=?`;
  const prior = db
    .prepare(
      "SELECT json_extract(e.data_json,'$.content') AS content " +
        match +
        ' ORDER BY e.id DESC LIMIT 1',
    )
    .get(repoId, key);
  const duplicate = db.prepare(
    'SELECT 1 ' +
      match +
      " AND json_extract(e.data_json,'$.request')=? LIMIT 1",
  );
  const fingerprint = (receipt?: Record<string, unknown>) =>
    receipt?.toolFree === true &&
    receipt.schema === true &&
    receipt.baseCommit &&
    receipt.systemHash &&
    receipt.promptHash
      ? sha256Canonical([
          receipt.baseCommit,
          receipt.systemHash,
          receipt.promptHash,
        ])
      : undefined;
  return {
    rejected: typeof prior?.content === 'string' ? prior.content : undefined,
    check(receipt?: Record<string, unknown>) {
      const request = fingerprint(receipt);
      if (request && duplicate.get(repoId, key, request))
        throw Error(
          'UNCHANGED_QA_REQUEST: This proposal already failed validation. Keep the retained draft and supply a targeted correction or new evidence.',
        );
    },
    rejection: (content: string, receipt?: Record<string, unknown>) => ({
      key,
      content,
      request: fingerprint(receipt),
    }),
  };
}

export function reviewedDraftRecovery(
  db: DatabaseSync,
  wf: RequirementSpecWorkflow,
  postId: string,
  threadId: string,
) {
  const source = wf.userInput;
  const latest = wf.reviewRounds.at(-1);
  if (
    !source ||
    !wf.repoId ||
    (wf.status !== 'drafting' && wf.status !== 'changes_requested') ||
    wf.freezeManifest ||
    latest?.reviewStage !== 'spec' ||
    !latest.panelComplete ||
    !approvedSource(latest) ||
    !latest.diagnostics?.resolvedBlockers?.length ||
    latest.diagnostics.unresolved ||
    latest.diagnostics.invalid.length ||
    latest.diagnostics.missing.length ||
    source.versions[0]?.messageId !== postId
  )
    return;
  const prefix = 'docs/changes/' + wf.changeId + '/';
  const row = db
    .prepare(
      `
    SELECT e.id,e.created_at,t.worktree_path,t.base_commit,t.branch,t.bot_id,
      json_extract(e.data_json,'$.pausedDraft') AS file
    FROM v4_visible_chief_threads t
    JOIN chief_thread_events e ON e.id=(SELECT max(id) FROM chief_thread_events WHERE thread_id=t.id)
    WHERE t.id=? AND t.repo_id=? AND t.session_id=? AND t.source_session_id=t.session_id
      AND t.channel_id=? AND t.source_post_id=? AND t.scope_json=json_array(json_extract(e.data_json,'$.pausedDraft'))
      AND t.status='paused' AND t.operation IS NULL
      AND t.mode='single_worker' AND t.thread_kind='engineering' AND t.worktree_path<>'' AND t.base_commit<>''
      AND t.terminal_id IS NULL AND t.orca_task_id IS NULL AND t.dispatch_id IS NULL
      AND e.kind='route-blocked' AND json_extract(e.data_json,'$.sourcePostId')=t.source_post_id
      AND json_extract(e.data_json,'$.workflowId')=?
      AND json_extract(e.data_json,'$.effect')='freeze_and_consult_critic'
      AND json_extract(e.data_json,'$.reasonCodes')='["repeated_error_fingerprint"]'
      AND ((t.bot_id='qa-visual-verifier' AND json_extract(e.data_json,'$.pausedDraft')=?
        AND EXISTS(SELECT 1 FROM chief_thread_events WHERE thread_id=t.id AND kind='qa-draft-rejected'))
        OR (t.bot_id='architect-lead' AND json_extract(e.data_json,'$.pausedDraft')=?))
      AND NOT EXISTS(SELECT 1 FROM chief_thread_events WHERE thread_id=t.id AND
        (kind='runtime-override' OR (kind='draft-documents-written' AND t.bot_id='qa-visual-verifier') OR
         (kind='resumed' AND json_extract(data_json,'$.reviewedDraft') IS NOT NULL)))
      AND NOT EXISTS(SELECT 1 FROM chief_threads WHERE repo_id=t.repo_id AND scope_json=t.scope_json
        AND (operation IS NOT NULL OR status IN ('queued','starting','running','awaiting_human')))
      AND NOT EXISTS(SELECT 1 FROM session_journal_entries j WHERE j.session_id=t.session_id AND j.channel_id=t.channel_id
        AND j.superseded_by_attempt_id IS NULL AND j.kind IN ('decision_prompt','native_prompt')
        AND (j.status IN ('pending','running') OR j.turn_id=t.source_post_id))
  `,
    )
    .get(
      threadId,
      wf.repoId,
      source.sessionId,
      source.channelId,
      postId,
      wf.id,
      prefix + 'test.md',
      prefix + 'tasks.md',
    );
  if (
    !row ||
    typeof row.created_at !== 'string' ||
    latest.startedAt <= row.created_at
  )
    return;
  const file = String(row.file);
  const botId = String(row.bot_id);
  const pausedAt = row.created_at;
  const before = wf.reviewRounds.findLast(
    r => r.reviewStage === 'spec' && r.completedAt <= pausedAt,
  );
  const base = reviewContent(before?.baseline);
  const updated = reviewContent(latest.baseline);
  if (
    !before?.panelComplete ||
    !approvedSource(before) ||
    before.requirementDigest !== latest.requirementDigest ||
    !base ||
    !updated ||
    base === updated ||
    !requestedDelivery(db, wf, postId) ||
    !availableWorkflow(wf) ||
    !draftAuthorScope(wf, botId, [file]) ||
    draftWriterCeiling(db, wf, file)
  )
    return;
  if (botId === 'architect-lead') {
    const joint = wf.reviewRounds.findLast(
      r => r.reviewStage === 'tasks_and_test',
    );
    const current = reviewDocuments(wf, path => path === file)[0];
    const rejected = joint?.baseline?.find(d => d.file === file);
    const failure = db
      .prepare(
        `SELECT json_extract(data_json,'$.error') AS error
        FROM chief_thread_events WHERE id=(SELECT max(id) FROM chief_thread_events WHERE thread_id=? AND kind='worker-failed')
        AND json_extract(data_json,'$.botId')=? AND json_extract(data_json,'$.readOnly')=0
        AND json_extract(data_json,'$.fileScope')=json_array(?)`,
      )
      .get(threadId, botId, file);
    if (
      !joint?.panelComplete ||
      joint.outcome !== 'changes_requested' ||
      joint.completedAt > pausedAt ||
      joint.round <= before.round ||
      joint.requirementDigest !== latest.requirementDigest ||
      !rejected ||
      current?.content !== rejected.content ||
      typeof failure?.error !== 'string' ||
      !failure.error.startsWith(file + ' · ') ||
      !/STALE_CONTRACT|TEST_OWNERSHIP|Aggregate npm test requires|SCRIPT_OWNER_CONFLICT/.test(
        failure.error,
      ) ||
      !latest.baseline ||
      latest.baseline.some(
        d =>
          /\/(?:spec|design)\.md$/.test(d.file) &&
          scriptContract(d.file, d.content).issue,
      )
    )
      return;
    const oldSteps = bootstrapRequirements(before.baseline).scriptSteps;
    const steps = bootstrapRequirements(latest.baseline).scriptSteps;
    if (
      !steps.some(
        step =>
          /^\x60(?:start|test:unit|test:e2e)\x60 /.test(step) &&
          !oldSteps.includes(step),
      )
    )
      return;
  } else if (
    wf.status !== 'drafting' ||
    wf.acceptancePlan ||
    listChangePackageFiles(wf.workspacePath, wf.changeId).includes(file)
  )
    return;
  const snapshot = draftRestartDigest(wf);
  if (snapshot)
    return {
      threadId,
      botId,
      workflowId: wf.id,
      file,
      pausedEvent: Number(row.id),
      round: latest.round,
      snapshot,
      baseCommit: String(row.base_commit),
      branch: String(row.branch),
      worktreePath: String(row.worktree_path),
    };
}

function exited(pid: number) {
  if (!isSafeReapPid(pid)) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

export async function interruptedDraftAuthor(
  runtime: Pick<ForgeRuntime, 'store' | 'runner' | 'dataDir'>,
  turn: SessionTurnSnapshot,
  wf: RequirementSpecWorkflow,
  entries: readonly SessionJournalEntry[],
) {
  const last = entries.at(-1);
  const call = entries.findLast(e => e.kind === 'tool_call');
  if (
    last?.kind !== 'turn_interrupted' ||
    last.payload.errorKind !== 'runtime_restarted' ||
    call?.status !== 'interrupted' ||
    !['thread_steer', 'thread_spawn'].includes(String(call.payload.tool)) ||
    entries.some(
      e =>
        e.kind === 'native_prompt' &&
        (e.payload.prompt as {status?: string})?.status === 'pending',
    ) ||
    entries.some(
      e => e.kind === 'tool_call' && e !== call && e.status === 'interrupted',
    )
  )
    return;
  const input = call.payload.input as
    | {
        action?: string;
        threadId?: string;
        targetFiles?: string[];
        botId?: string;
      }
    | undefined;
  const {sessionId, channelId, sourcePostId} = turn;
  const {db} = runtime.store;
  const project = projectId(wf.workspacePath);
  if (
    !project ||
    !input ||
    !wf.repoId ||
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='native_attempts'")
      .get()
  )
    return;
  const query =
    db.prepare(`SELECT t.id,t.scope_json,t.bot_id,t.worktree_path,t.branch,e.id event,e.data_json,a.prompt_audit,a.started
    FROM v4_visible_chief_threads t
    JOIN chief_thread_events e ON e.id=(SELECT max(id) FROM chief_thread_events WHERE thread_id=t.id)
    JOIN native_attempts a ON a.thread=t.id AND a.project=? AND a.operation=t.source_post_id AND a.session=t.session_id AND a.role=t.bot_id
    WHERE t.repo_id=? AND t.session_id=? AND t.source_session_id=t.session_id AND t.source_post_id=? AND t.channel_id=?
    AND t.status='paused' AND t.error=? AND t.operation IS NULL AND t.terminal_id IS NULL AND t.mode='single_worker'
    AND t.thread_kind='engineering' AND t.dispatch_id IS NULL AND t.orca_task_id IS NULL
    AND e.kind='worker-request' AND e.created_at>=? AND a.ok IS NULL AND a.cli='codex'
    AND NOT EXISTS (SELECT 1 FROM chief_thread_events WHERE thread_id=t.id AND kind='runtime-override')
    AND NOT EXISTS (SELECT 1 FROM chief_threads WHERE repo_id=t.repo_id AND status IN ('queued','starting','running','awaiting_human'))`);
  const current = () =>
    query.all(
      project,
      wf.repoId!,
      sessionId,
      sourcePostId,
      channelId,
      interruptedCheckout,
      call.createdAt,
    );
  const rows = current();
  const row = rows[0];
  if (!row || rows.length !== 1) return;
  const threadId = String(row.id),
    botId = String(row.bot_id);
  const files = JSON.parse(String(row.scope_json)) as string[];
  if (
    call.payload.tool === 'thread_steer'
      ? input.action !== 'continue' || input.threadId !== threadId
      : input.botId !== botId ||
        JSON.stringify(input.targetFiles) !== row.scope_json
  )
    return;
  const {workerId, receipt, draftSnapshot} = JSON.parse(String(row.data_json));
  const audit = JSON.parse(String(row.prompt_audit));
  const file = files[0]!;
  const started = row.started;
  const liveWindow = () => {
    const now = Date.now();
    return (
      typeof started === 'number' &&
      Number.isSafeInteger(started) &&
      started >= Date.parse(call.createdAt) &&
      started <= now &&
      Number.isSafeInteger(receipt?.hardCeilingMs) &&
      now - started < receipt.hardCeilingMs
    );
  };
  if (
    !draftSnapshot ||
    !/^wk-[a-f0-9]+$/.test(workerId) ||
    !receipt?.schema ||
    receipt.toolFree !== true ||
    receipt.attempt !== 1 ||
    receipt.phase !== 'initial' ||
    audit?.toolFree !== true ||
    !audit.promptHash ||
    audit.promptHash !== receipt.promptHash ||
    !exited(audit.pid) ||
    !liveWindow() ||
    !draftAuthorScope(wf, botId, files) ||
    draftWriterCeiling(db, wf, file) ||
    draftRestartDigest(wf) !== draftSnapshot
  )
    return;
  const git = new TaskGitCandidate(runtime.runner);
  const root = join(runtime.dataDir, 'worktrees', 'chief');
  const common = await git.commonDirectory(wf.workspacePath);
  for (const id of [threadId, workerId]) {
    const path = join(root, worktreeDirectoryName(wf.repoId, id, id));
    const branch = worktreeBranchName(id, id);
    if (
      (id === threadId &&
        (row.worktree_path !== path || row.branch !== branch)) ||
      relative(path, realpathSync(path)) ||
      relative(path, await git.root(path)) ||
      relative(common, await git.commonDirectory(path)) ||
      (await git.git(path, ['branch', '--show-current'])).trim() !== branch ||
      (await git.git(path, ['rev-parse', 'HEAD'])).trim() !==
        receipt.baseCommit ||
      (
        await git.git(path, [
          '--no-optional-locks',
          'status',
          '--porcelain=v1',
          '-z',
          '--untracked-files=all',
          '--ignored=matching',
          '--ignore-submodules=none',
        ])
      ).length
    )
      return;
  }
  if (
    !liveWindow() ||
    JSON.stringify(current()) !== JSON.stringify(rows) ||
    draftRestartDigest(wf) !== draftSnapshot
  )
    return;
  return {
    threadId,
    workerId: String(workerId),
    file,
    botId,
    event: Number(row.event),
  };
}
