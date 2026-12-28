import {realpathSync} from 'node:fs';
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
} from './draft-document-gate.ts';

export const interruptedCheckout = '运行时中断，需重新核对工作树';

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
