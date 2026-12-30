import {uncommittedProposal} from '../bots/frozen-recovery.ts';
import {bootstrapTestFile} from '../spec-workflow/initial-verification.ts';
import {
  permittedBuildPath,
  permittedSource,
} from '../spec-workflow/local-task-files.ts';
import {browserArchiveTarget} from '../verification/testing/frozen-project-records.ts';
import {browserDependencyReplay} from '../verification/testing/candidate-return.ts';
import {
  testPilotEnabled,
  workflowTestPlan,
} from '../verification/testing/bot-verification.ts';
import {codingBudget, frozenDispatch} from '../orchestration/coding-budget.ts';
import {validReviewFilter} from '../codex/codex-review-files.ts';
import {
  failedIntegratedNode,
  type IntegratedRepairSource,
} from './session-plan-projection.ts';
import {validDraft} from '../spec-workflow/acceptance-draft.ts';
import {
  availableWorkflow,
  packageEntry,
  projectEntry,
} from '../spec-workflow/spec-workflow-store.ts';
import {
  boundLocalTask,
  localCheckRequest,
  localTaskPlan,
} from '../spec-workflow/local-task-plan.ts';
import {localCheckCommands} from '../spec-workflow/local-task-command.ts';
import {inWorkflowScope} from './workflow-scope.ts';
import {
  frozenExecution,
  staleTaskBindings,
  boundTaskExecution,
  integrationState,
  independentRetryBase,
  pinnedVerificationAllowed,
} from '../spec-workflow/frozen-execution.ts';
import {linkedContinuation} from '../spec-workflow/entry-link-repair.ts';
import {isSafeRelativeFilePath} from '../spec-workflow/scoped-file-path.ts';
import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import {scopesOverlap} from '../core/glob-scope.ts';
import {chiefToolSchemas} from '../bots/chief-tool-contract.ts';
import {randomUUID} from 'node:crypto';
import {
  directoryIdentity,
  currentRepository,
} from '../persistence/project-identity.ts';
import {isAbsolute, relative} from 'node:path';
import {isBotInboxConversation} from '../../shared/bot-chat.ts';
import {readChiefDecision} from '../spec-workflow/chief-review-decision.ts';
import {
  isDraftDocumentPath,
  currentCardCompilation,
  checkDraftReassignment,
  draftAuthorScope,
  draftDocumentWorkflow,
} from '../spec-workflow/draft-document-gate.ts';
import {
  validateChangeId,
  type RequirementSpecWorkflow,
} from '../../shared/spec-workflow.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {MasterSession} from '../../shared/v4-types.ts';

type Args = Record<string, unknown>;
type WaitListener = (waiting: boolean, executing?: boolean) => void;
export interface ProjectHostPermission {
  blockedReview?(tool: string, args: Args): boolean;
  approvalContext?(): string;
  observeWait?(listener: WaitListener): void;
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
  const repo = store.getRepository(session.repoId);
  if (!repo || !currentRepository(store, repo)) return null;
  const identity = directoryIdentity(repo.localPath);
  const workspace = directoryIdentity(session.workspacePath);
  return identity && workspace && !relative(identity.root, workspace.root)
    ? identity
    : null;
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

export function activeFeedbackAuthor(
  store: ForgeStore,
  session: MasterSession,
  tool: string,
  args: Args,
) {
  if (
    tool !== 'thread_steer' ||
    args.action !== 'continue' ||
    typeof args.threadId !== 'string' ||
    typeof args.instruction !== 'string' ||
    !args.instruction.trim() ||
    Object.keys(args).some(
      k => !['threadId', 'instruction', 'action', 'description'].includes(k),
    )
  )
    return;
  const row = store.db
    .prepare(
      `SELECT t.bot_id FROM v4_visible_chief_threads t
     WHERE t.id=? AND t.session_id=? AND t.source_session_id=? AND t.repo_id=?
       AND t.thread_kind='engineering' AND t.status='running' AND t.operation='continue'
       AND t.mode='single_worker' AND t.orca_task_id IS NULL AND t.dispatch_id IS NULL
       AND EXISTS(SELECT 1 FROM chief_thread_events WHERE thread_id=t.id AND kind='local-task-binding')
       AND NOT EXISTS(SELECT 1 FROM chief_thread_events WHERE thread_id=t.id AND kind='runtime-override')`,
    )
    .get(args.threadId, session.id, session.id, session.repoId);
  return typeof row?.bot_id === 'string' ? row.bot_id : undefined;
}

export function checkThreadOperation(
  store: ForgeStore,
  session: MasterSession,
  toolName: string,
  args: Args,
  workflow: (id: string) => RequirementSpecWorkflow | null | undefined,
  acceptance?: AutoScope['acceptance'],
  workflows?: AutoScope['workflows'],
) {
  if (
    toolName === 'thread_reassign' &&
    typeof args.threadId === 'string' &&
    typeof args.targetBotId === 'string'
  ) {
    const prior = store.db
      .prepare(
        `SELECT t.status, t.scope_json, t.bot_id,
      (SELECT json_extract(e.data_json,'$.pausedDraft') FROM chief_thread_events e
       WHERE e.thread_id=t.id AND e.kind='route-blocked' ORDER BY e.id DESC LIMIT 1) AS file
      FROM v4_visible_chief_threads t
      WHERE t.id=? AND t.repo_id=? AND t.source_session_id=?`,
      )
      .get(args.threadId, session.repoId, session.id);
    if (
      prior?.file &&
      prior.status === 'paused' &&
      prior.bot_id === args.targetBotId
    )
      throw Error(
        'repeated_error_fingerprint: Reassigning the paused draft to its current author would repeat the same request. Preserve the pause and use the independent diagnosis.',
      );
    if (prior && workflows) {
      const paths = JSON.parse(String(prior.scope_json)) as string[];
      const draft = draftDocumentWorkflow(workflows(), paths);
      if (draft)
        checkDraftReassignment(
          store.db,
          draft,
          paths,
          args.targetBotId,
          prior.status === 'paused',
        );
    }
  }
  if (
    typeof args.threadId === 'string' &&
    (toolName === 'verify_run_gates' ||
      toolName === 'thread_verify_claim' ||
      toolName === 'thread_resume' ||
      (toolName === 'thread_steer' && args.action === 'continue'))
  ) {
    const task = boundLocalTask(
      store,
      args.threadId,
      session.id,
      session.repoId,
      workflow,
    );
    if (task && activeFeedbackAuthor(store, session, toolName, args)) return;
    if (
      task &&
      (toolName === 'thread_verify_claim' || toolName === 'verify_run_gates')
    ) {
      if (task.paused && task.threadId === args.threadId)
        throw Error(
          'The task is paused. Resolve the pause and resume the original thread before requesting a check.',
        );
      const request = localCheckRequest(task, args.threadId);
      const omitted =
        args.buildRoot === undefined && args.outputs === undefined;
      if (
        toolName !== 'thread_verify_claim' ||
        String(args.command).trim() !== task.verify.trim() ||
        (args.readFiles !== undefined &&
          JSON.stringify(args.readFiles) !==
            JSON.stringify(request.readFiles)) ||
        (omitted && task.build
          ? !task.current || task.threadId !== args.threadId
          : args.buildRoot !== request.buildRoot ||
            JSON.stringify(args.outputs) !== JSON.stringify(request.outputs))
      )
        throw Error(
          JSON.stringify({
            code: 'LOCAL_TASK_CHECK_REQUIRED',
            retryable: false,
            next: 'Use this registered request. A check alone cannot publish generated output.',
            ...request,
          }),
        );
      localCheckCommands(task, request.command.trim());
      if (!task.current || task.threadId !== args.threadId || task.active)
        throw Error(
          'Wait for a current publication from this task before checking it.',
        );
      return {
        request,
        publication: task.publicationId,
        receipt: task.previousCheck,
      };
    }
  }
  if (
    (toolName === 'thread_resume' ||
      (toolName === 'thread_steer' && args.action === 'continue')) &&
    typeof args.threadId === 'string'
  ) {
    const prior = store.db
      .prepare(
        `SELECT t.status='queued' OR (t.thread_kind='engineering' AND
        (t.operation IS NOT NULL OR t.status IN ('running','starting'))) AS scheduled,
        EXISTS (SELECT 1 FROM chief_thread_events e WHERE e.thread_id=t.id
          AND e.kind='frozen-integration') AS integrated
      FROM v4_visible_chief_threads t
      WHERE t.id=? AND t.repo_id=? AND t.source_session_id=?`,
      )
      .get(args.threadId, session.repoId, session.id);
    if (prior?.scheduled)
      throw Error(
        'This thread is already scheduled. No additional work started. Use thread_list_status to inspect it.',
      );
    if (
      prior?.integrated &&
      !(
        typeof args.instruction === 'string' &&
        args.instruction.trim() &&
        failedIntegratedNode(store, session.id, args.threadId, acceptance)
      )
    ) {
      const formal = store.db
        .prepare(
          `SELECT 1 FROM chief_thread_events e JOIN orch_verification_budget v
        ON v.workflow=json_extract(e.data_json,'$.workflowId') AND v.session=?
        WHERE e.thread_id=? AND e.kind='frozen-integration' LIMIT 1`,
        )
        .get(session.id, args.threadId);
      if (formal)
        throw Error(
          'Formal verification has started for this integrated task. A CHECK or FAIL message cannot reopen it. Do not repeat the dispatch or change the checkout. Use the current acceptance card and preserve all conflicting evidence. If a passing candidate has a confirmed defect, report it for a targeted human return and stop. Never approve or return on behalf of the user.',
        );
      throw Error(
        'This frozen task is already integrated. Resume and continue cannot change its tree. Read the original integrationCheckpoint via thread_list_status. Preserve any failed independent check. For a newly observed source defect before formal QA, ask qa-visual-verifier to reproduce read-only via bot_message. Include one exact line CHECK <full current integration commit> <task code> <REQ id> <owned src/ path>. Only if independently reproduced on that commit, QA should reply with that line replacing CHECK with FAIL, then actual versus expected evidence. Resume the original owner with that evidence. Do not repeat without new evidence.',
      );
    }
  }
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
      return (
        only('limit', 'claim') &&
        (args.claim === undefined || args.claim === false) &&
        (args.limit === undefined ||
          (typeof args.limit === 'number' &&
            Number.isInteger(args.limit) &&
            args.limit > 0 &&
            args.limit <= 50))
      );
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

interface AutoScope {
  sourcePostId?: string;
  channelId?: string;
  resumeDraft?(threadId: string): string | undefined;
  coordinatorName?(): string | undefined;
  acceptance?: IntegratedRepairSource;
  verifyFrozen?(workflowId: string): boolean;
  repairDecision?(
    workflow: RequirementSpecWorkflow,
  ): 'pending' | 'pause' | 'repair-once' | undefined;
  canReviewLocal?(workflowId: string, taskId: string): boolean;
  workflows(): readonly RequirementSpecWorkflow[];
  enabled(botId: string): boolean;
  ownsFrozenTask?(id: string, owner?: string): boolean;
  sameRoute?(botId: string, cli: unknown, model: unknown): boolean;
}

function draftRequirements(value: unknown) {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 200) return false;
  const ids = new Set<string>();
  const fields = [
    'reqId',
    'title',
    'detail',
    'verificationCheck',
    'owner',
    'deltaKind',
  ];
  return value.every(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const row = item as Record<string, unknown>;
    if (
      !Object.keys(row).every(k => fields.includes(k) || k === 'moduleName') ||
      !fields.every(k => typeof row[k] === 'string' && row[k].trim()) ||
      !Object.values(row).every(
        v => typeof v === 'string' && v.length <= 8000 && !v.includes('\0'),
      ) ||
      !['ADDED', 'MODIFIED', 'REMOVED'].includes(String(row.deltaKind)) ||
      !/^REQ-[\w-]{1,96}$/.test(String(row.reqId)) ||
      ids.has(String(row.reqId)) ||
      !/^[\w-]{1,80}$/.test(String(row.owner))
    )
      return false;
    ids.add(String(row.reqId));
    return true;
  });
}
function currentSystemRun(
  store: ForgeStore,
  sessionId: string,
  workflowId: string,
  runId: string,
) {
  return !!store.db
    .prepare(
      "SELECT 1 FROM orch_runs r JOIN orch_tasks t ON t.run_id=r.id JOIN orch_task_quality q ON q.task_id=t.id WHERE r.id=? AND r.session_id=? AND r.status='active' AND json_extract(q.binding_json,'$.stage')='system' AND json_extract(q.binding_json,'$.workflowId')=?",
    )
    .get(runId, sessionId, workflowId);
}

function routineOperation(
  tool: string,
  args: Args,
  session: MasterSession,
  scope: AutoScope,
  store: ForgeStore,
): boolean {
  const only = (...keys: string[]) =>
    Object.keys(args).every(k => keys.includes(k));
  const bot = args.botId;
  if (tool === 'bot_list' || tool === 'workspace_list_projects') return only();
  if (
    tool === 'qa_acceptance_run' &&
    (args.mode === 'run' || args.mode === undefined)
  ) {
    if (
      !only('mode', 'workflowId', 'retryRunId', 'runTitle', 'taskId') ||
      typeof args.workflowId !== 'string' ||
      (args.runTitle !== undefined &&
        (typeof args.runTitle !== 'string' ||
          args.runTitle.length > 240 ||
          /[\0\r\n]/.test(args.runTitle)))
    )
      return false;
    const wf = scope.workflows().find(w => w.id === args.workflowId);
    if (
      !wf ||
      wf.status !== 'handed_off' ||
      !wf.integrity?.ok ||
      !wf.freezeManifest ||
      relative(session.workspacePath, wf.workspacePath) ||
      !scope.enabled('independent-critic') ||
      !scope.enabled('qa-visual-verifier') ||
      !scope.verifyFrozen?.(wf.id) ||
      !wf.taskBindings?.length ||
      (args.taskId !== undefined &&
        (args.mode !== 'run' ||
          typeof args.taskId !== 'string' ||
          !wf.taskBindings.some(b => b.code === args.taskId))) ||
      !wf.taskBindings.every(
        t =>
          t.frozenAt === wf.freezeManifest?.frozenAt &&
          scope.ownsFrozenTask?.(t.taskId),
      )
    )
      return false;
    try {
      if (
        args.retryRunId !== undefined &&
        (typeof args.retryRunId !== 'string' ||
          !currentSystemRun(store, session.id, wf.id, args.retryRunId))
      )
        return false;
      const plan = workflowTestPlan(wf, session.id);
      if (!plan.suites.size || !testPilotEnabled(plan.testPilot)) return false;
      const repo = session.repoId && store.getRepository(session.repoId);
      if (
        !repo ||
        wf.repoId !== repo.id ||
        wf.userInput?.sessionId !== session.id
      )
        return false;
      const allowed = new Set<string>();
      for (const binding of wf.taskBindings) {
        const owner = frozenDispatch(
          store.db,
          session.id,
          repo.id,
          wf.id,
          binding.taskId,
        );
        const bound = boundTaskExecution(store, session.id, {
          ...binding,
          workflowId: wf.id,
        });
        if (
          !owner ||
          owner.status !== 'completed' ||
          owner.task_status !== 'completed' ||
          !bound?.receipt ||
          bound.id !== owner.id
        )
          return false;
        const frozen = frozenExecution(
          wf,
          binding.taskId,
          JSON.parse(String(owner.scope_json)),
          repo.verifyCommand,
        );
        if (!frozen.entry || owner.fingerprint !== frozen.fingerprint)
          return false;
        for (const file of frozen.task.scope ?? []) allowed.add(file);
      }
      return [...plan.suites.values()].every(
        suite =>
          ['node', 'playwright'].includes(suite.framework) &&
          !suite.double &&
          suite.files.length > 0 &&
          suite.files.every(
            file => allowed.has(file) && bootstrapTestFile(file),
          ),
      );
    } catch {
      return false;
    }
  }
  if (tool === 'qa_acceptance_run' && args.mode === 'node')
    return (
      only('mode', 'taskId', 'artifacts', 'workflowId', 'runTitle') &&
      (args.runTitle === undefined ||
        (typeof args.runTitle === 'string' &&
          args.runTitle.length <= 240 &&
          !/[\0\r\n]/.test(args.runTitle))) &&
      (args.workflowId === undefined ||
        scope
          .workflows()
          .some(
            w =>
              w.id === args.workflowId &&
              ((w.status === 'handed_off' && w.integrity?.ok) ||
                (typeof args.taskId === 'string' &&
                  scope.canReviewLocal?.(w.id, args.taskId))),
          )) &&
      typeof args.taskId === 'string' &&
      (args.artifacts === undefined ||
        (Array.isArray(args.artifacts) &&
          args.artifacts.every(f => typeof f === 'string')))
    );
  if (tool === 'project_supervision_pulse') {
    try {
      const query = chiefToolSchemas.project_supervision_pulse.parse(args);
      return (
        only('sessionId', 'repoId', 'stallThresholdSec') &&
        (query.repoId === undefined || query.repoId === session.repoId) &&
        (query.sessionId === undefined || query.sessionId === session.id)
      );
    } catch {
      return false;
    }
  }
  if (tool === 'thread_mailbox_check') {
    const {runId, ...query} = args;
    return (
      projectControlOperation(tool, query, session) &&
      (runId === undefined ||
        runId === session.id ||
        (typeof runId === 'string' &&
          !!store.db
            .prepare('SELECT 1 FROM orch_runs WHERE id=? AND session_id=?')
            .get(runId, session.id)))
    );
  }
  if (tool === 'thread_read_report') {
    try {
      const {dispatchId} = chiefToolSchemas.thread_read_report.parse(args);
      return (
        only('dispatchId', 'offset') &&
        !!store.db
          .prepare(
            `SELECT 1 FROM orch_dispatches d
         JOIN orch_runs r ON r.id=d.run_id
         JOIN v4_master_sessions s ON s.id=r.session_id
         WHERE d.id=? AND s.id=? AND s.repo_id=? AND d.status NOT IN ('pending','dispatched')`,
          )
          .get(dispatchId, session.id, session.repoId)
      );
    } catch {
      return false;
    }
  }
  if (
    tool === 'thread_inspect_diff' ||
    tool === 'thread_inspect_trace' ||
    tool === 'thread_audit_turn'
  ) {
    try {
      const {threadId} = chiefToolSchemas[tool].parse(args);
      return !!store.db
        .prepare(
          'SELECT 1 FROM v4_visible_chief_threads WHERE id=? AND repo_id=? AND (source_session_id=? OR (source_session_id IS NULL AND session_id=?))',
        )
        .get(threadId, session.repoId, session.id, session.id);
    } catch {
      return false;
    }
  }
  if (tool === 'verify_run_gates' || tool === 'thread_verify_claim') {
    try {
      const claim = tool === 'thread_verify_claim';
      if (
        claim
          ? !only('threadId', 'command', 'timeoutMs', 'outputs', 'readFiles')
          : !only('threadId', 'gateSuite') || args.gateSuite !== 'fast'
      )
        return false;
      const {threadId} = chiefToolSchemas[tool].parse(args);
      const row = store.db
        .prepare(
          "SELECT t.bot_id,t.scope_json,e.data_json FROM chief_threads t JOIN chief_thread_events e ON e.thread_id=t.id WHERE t.id=? AND t.repo_id=? AND t.session_id=? AND t.source_session_id=? AND t.operation IS NULL AND t.status='ready' AND t.thread_kind='engineering' AND e.kind='frozen-integration' AND NOT EXISTS (SELECT 1 FROM chief_thread_events o WHERE o.thread_id=t.id AND o.kind='runtime-override') ORDER BY e.id DESC LIMIT 1",
        )
        .get(threadId, session.repoId, session.id, session.id);
      if (!row || row.bot_id !== 'core-builder' || !scope.enabled(row.bot_id))
        return false;
      const cp = JSON.parse(String(row.data_json));
      const repo = store.getRepository(session.repoId);
      const wf = scope.workflows().find(w => w.id === cp.workflowId);
      if (
        !repo ||
        wf?.status !== 'handed_off' ||
        !scope.verifyFrozen?.(wf.id) ||
        !scope.ownsFrozenTask?.(cp.taskId, String(row.bot_id))
      )
        return false;
      const plan = frozenExecution(
        wf,
        cp.taskId,
        JSON.parse(String(row.scope_json)),
        repo.verifyCommand,
      );
      if (
        !pinnedVerificationAllowed(
          plan,
          repo.verifyCommand,
          claim ? args.command : undefined,
        ) ||
        plan.task.owner !== row.bot_id ||
        [args.outputs, args.readFiles].some(
          files =>
            files !== undefined &&
            JSON.stringify(files) !== JSON.stringify(plan.task.scope),
        ) ||
        cp.verification?.exitCode !== 0
      )
        return false;
      return integrationState(
        store,
        repo.id,
        session.id,
        plan,
        repo.verifyCommandRevision ?? 0,
        repo.verifyCommand,
      ).checkpoints.some(
        c =>
          c.commit === cp.commit &&
          c.tree === cp.tree &&
          c.taskId === plan.taskId,
      );
    } catch {
      return false;
    }
  }
  if (tool === 'thread_resume' || tool === 'thread_steer') {
    const sender = 'senderKind' in args || 'senderName' in args;
    if (
      (sender &&
        (tool !== 'thread_steer' ||
          args.senderKind !== 'bot' ||
          typeof args.senderName !== 'string' ||
          !args.senderName ||
          args.senderName !== scope.coordinatorName?.())) ||
      !only(
        'threadId',
        'instruction',
        ...(args.readOnly === false ? ['readOnly'] : []),
        ...(tool === 'thread_steer'
          ? ['action', 'senderKind', 'senderName', 'mode']
          : []),
      ) ||
      (tool === 'thread_steer' &&
        (args.action !== 'continue' ||
          (args.mode !== undefined && args.mode !== 'single_worker'))) ||
      typeof args.instruction !== 'string' ||
      !args.instruction.trim()
    )
      return false;
    try {
      const {threadId} = chiefToolSchemas[tool].parse(args);
      const authorId =
        tool === 'thread_resume' && scope.resumeDraft?.(threadId);
      if (authorId) return scope.enabled(authorId);
      const author = activeFeedbackAuthor(store, session, tool, args);
      if (author)
        return (
          scope.enabled(author) &&
          !!boundLocalTask(store, threadId, session.id, session.repoId, id =>
            scope.workflows().find(w => w.id === id),
          )
        );
      const row = store.db
        .prepare(
          `SELECT bot_id,scope_json,session_id,base_commit,dispatch_id,orca_task_id,mode,worktree_path FROM v4_visible_chief_threads WHERE id=? AND repo_id=? AND source_session_id=?
      AND status IN ('ready','failed') AND operation IS NULL AND thread_kind='engineering'
      AND NOT EXISTS(SELECT 1 FROM chief_thread_events WHERE thread_id=? AND kind='runtime-override')`,
        )
        .get(threadId, session.repoId, session.id, threadId);
      if (
        !row ||
        !scope.enabled(String(row.bot_id)) ||
        (args.mode !== undefined &&
          (!row.orca_task_id || args.mode !== row.mode))
      )
        return false;
      const paths = JSON.parse(String(row.scope_json));
      if (!Array.isArray(paths) || !paths.every(p => typeof p === 'string'))
        return false;
      if (
        tool === 'thread_steer' &&
        row.session_id === session.id &&
        row.mode === 'single_worker' &&
        row.worktree_path &&
        !row.orca_task_id &&
        !row.dispatch_id
      ) {
        const task = boundLocalTask(
          store,
          threadId,
          session.id,
          session.repoId,
          id => scope.workflows().find(w => w.id === id),
        );
        if (task) return !sender && task.current;
      }
      const draft = draftDocumentWorkflow(scope.workflows(), paths);
      if (draft)
        return (
          !!row.worktree_path &&
          !row.orca_task_id &&
          (!sender ||
            (row.session_id === session.id &&
              row.mode === 'single_worker' &&
              !row.dispatch_id)) &&
          draftAuthorScope(draft, row.bot_id, paths)
        );
      if (
        sender ||
        row.bot_id !== 'core-builder' ||
        row.session_id !== session.id ||
        row.mode !== 'single_worker' ||
        !row.base_commit ||
        (!row.worktree_path && tool !== 'thread_resume')
      )
        return false;
      const saved = store.db
        .prepare(
          "SELECT data_json FROM chief_thread_events WHERE thread_id=? AND kind='frozen-task-binding' ORDER BY id DESC LIMIT 1",
        )
        .get(threadId);
      if (!saved) return false;
      const binding = JSON.parse(String(saved.data_json));
      const repair = failedIntegratedNode(
        store,
        session.id,
        threadId,
        scope.acceptance,
      );
      const beforeDispatch =
        tool === 'thread_resume' &&
        row.orca_task_id &&
        !row.dispatch_id &&
        row.worktree_path &&
        store.db
          .prepare(
            `SELECT 1 FROM orch_tasks t JOIN orch_runs r ON r.id=t.run_id
           JOIN orch_task_quality q ON q.task_id=t.id
           JOIN chief_threads c ON c.orca_task_id=t.id
           WHERE t.id=? AND r.session_id=? AND r.status='active' AND t.status='ready'
           AND c.id=? AND c.status='failed' AND c.dispatch_id IS NULL
           AND json_extract(q.binding_json,'$.stage')='coding'
           AND json_extract(q.binding_json,'$.workflowId')=?
           AND NOT EXISTS(SELECT 1 FROM orch_dispatches d WHERE d.task_id=t.id)
           AND NOT EXISTS(SELECT 1 FROM chief_thread_events e WHERE e.thread_id=c.id AND e.kind LIKE 'worker-%')`,
          )
          .get(row.orca_task_id, session.id, threadId, binding.workflowId);
      if (!beforeDispatch && (row.orca_task_id || row.dispatch_id)) {
        const budget = row.orca_task_id
          ? codingBudget(store.db, String(row.orca_task_id))
          : undefined;
        if (
          budget?.reason &&
          !(
            (budget.reason === 'RESOURCE_LIMIT' ||
              (budget.reason === 'REVISION_LIMIT' &&
                repair?.system?.restriction?.lane === 'acceptance')) &&
            tool === 'thread_resume' &&
            repair?.system?.restriction &&
            repair.system.restriction.taskId === row.orca_task_id &&
            repair.system.restriction.dispatchId === row.dispatch_id
          ) &&
          !(
            tool === 'thread_resume' &&
            repair?.system?.testExtension &&
            budget.reason ===
              (repair.system.testExtension.paired
                ? 'RESOURCE_LIMIT'
                : 'REVISION_LIMIT') &&
            repair.system.testExtension.taskId === row.orca_task_id &&
            repair.system.testExtension.dispatchId === row.dispatch_id
          )
        )
          return false;
        if (
          !row.orca_task_id ||
          !row.dispatch_id ||
          !row.worktree_path ||
          !store.db
            .prepare(
              `SELECT 1 FROM orch_tasks t JOIN orch_runs r ON r.id=t.run_id
           JOIN orch_task_quality q ON q.task_id=t.id
           JOIN orch_dispatches d ON d.task_id=t.id AND d.run_id=t.run_id
           WHERE t.id=? AND r.session_id=? AND r.status='active' AND d.id=? AND d.worktree_path=?
           AND ((t.status IN ('ready','failed') AND ((d.status='failed' AND d.failure_count<3 AND (?=1 OR d.attempt_number<3+COALESCE(
              (SELECT MAX(x.attempt_number) FROM orch_dispatches x WHERE x.task_id=t.id AND x.breaker_reset_at IS NOT NULL),0)))
              OR (d.status='circuit_broken' AND d.breaker_reset_at IS NOT NULL)))
             OR (?=1 AND t.status='completed' AND d.status='completed'))
           AND d.completed_at IS NOT NULL AND d.capability_revoked_at IS NOT NULL
           AND json_extract(q.binding_json,'$.stage')='coding'
           AND json_extract(q.binding_json,'$.workflowId')=?
           AND NOT EXISTS(SELECT 1 FROM orch_dispatches x WHERE x.task_id=t.id AND x.attempt_number>d.attempt_number)`,
            )
            .get(
              row.orca_task_id,
              session.id,
              row.dispatch_id,
              row.worktree_path,
              budget ? 1 : 0,
              repair ? 1 : 0,
              binding.workflowId,
            )
        )
          return false;
      }
      const wf = scope.workflows().find(w => w.id === binding.workflowId);
      const repo = store.getRepository(session.repoId);
      if (
        !repo ||
        !wf ||
        wf.status !== 'handed_off' ||
        wf.freezeManifest?.frozenAt !== binding.frozenAt ||
        !scope.ownsFrozenTask?.(binding.taskId)
      )
        return false;
      const plan = frozenExecution(
        wf,
        binding.taskId,
        paths,
        repo.verifyCommand,
      );
      if (
        !plan.entry ||
        (beforeDispatch && !plan.initial) ||
        plan.task.owner !== row.bot_id ||
        plan.task.id !== binding.code
      )
        return false;
      const state = integrationState(
        store,
        repo.id,
        session.id,
        plan,
        repo.verifyCommandRevision ?? 0,
        repo.verifyCommand,
      );
      if (
        (repair
          ? state.latest?.commit !== repair.commit ||
            repair.taskId !== binding.taskId ||
            (!repair.system && state.latest.taskId !== binding.taskId) ||
            (!repair.system?.operatorReopen &&
              state.checkpoints.filter(c => c.taskId === binding.taskId)
                .length >=
                (repair.system?.testExtension
                  ? repair.system.testExtension.nodeRepairs + 2
                  : 3 + (repair.system?.extraNodeRepairs ?? 0)))
          : state.done.has(plan.task.id)) ||
        (!repair &&
          state.latest &&
          state.latest.commit !== row.base_commit &&
          !independentRetryBase(
            plan,
            state.checkpoints,
            String(row.base_commit),
          ))
      )
        return false;
      const attempts = store.db
        .prepare(
          `SELECT kind, json_extract(data_json,'$.workerId') worker FROM chief_thread_events
           WHERE thread_id=? AND kind IN ('worker-failed','worker-end') ORDER BY id DESC LIMIT 10`,
        )
        .all(threadId);
      if (!repair && state.latest && state.latest.commit !== row.base_commit) {
        const end = attempts.findIndex(a => a.kind === 'worker-end');
        const saved = attempts
          .slice(0, end < 0 ? attempts.length : end)
          .map(a => a.worker && store.v4.getScopedEditReceipt(String(a.worker)))
          .find(
            (
              r,
            ): r is NonNullable<
              ReturnType<typeof store.v4.getScopedEditReceipt>
            > => !!r,
          );
        if (!saved) {
          if (
            !linkedContinuation(store, threadId, state.latest) &&
            !uncommittedProposal(
              store.db,
              threadId,
              String(row.base_commit),
              plan,
            )
          )
            return false;
        } else if (
          saved.baseCommit !== row.base_commit ||
          saved.sessionId !== session.id ||
          saved.repoId !== repo.id ||
          saved.verifyCommand !== repo.verifyCommand ||
          saved.verifyCommandRevision !== repo.verifyCommandRevision ||
          saved.authorizedPaths.length !== paths.length ||
          !saved.authorizedPaths.every(p => paths.includes(p))
        )
          return false;
      }
      const grant =
        typeof row.orca_task_id === 'string' &&
        typeof row.dispatch_id === 'string' &&
        store.db
          .prepare(
            `SELECT grant_reason, failure FROM orch_coding_budget WHERE dispatch=? AND task=? AND project=?
               AND workflow=? AND card=? AND fingerprint=? AND owner=?
               AND (grant_reason='progress' OR (?=1 AND grant_reason='task_limit'
                 AND failure='context' AND candidate IS NULL AND tree IS NULL))
               AND length(trim(grant_detail))>0`,
          )
          .get(
            row.dispatch_id,
            row.orca_task_id,
            session.repoId,
            plan.workflowId,
            plan.taskId,
            plan.fingerprint,
            row.bot_id,
            repair?.failures?.length ? 1 : 0,
          );
      if (
        attempts.length >= 3 &&
        attempts
          .slice(0, 3)
          .every(
            a =>
              a.kind === 'worker-failed' &&
              (!a.worker || !store.v4.getScopedEditReceipt(String(a.worker))),
          ) &&
        !grant &&
        !(
          tool === 'thread_resume' &&
          typeof row.dispatch_id === 'string' &&
          browserDependencyReplay(store, threadId, row.dispatch_id, plan)
            ?.attestation
        )
      )
        return false;
      if (
        store.db
          .prepare(
            'SELECT 1 FROM chief_heartbeat_threads WHERE id=? AND consecutive>=2',
          )
          .get(threadId)
      ) {
        if (
          tool !== 'thread_resume' ||
          typeof row.dispatch_id !== 'string' ||
          !grant ||
          grant.grant_reason !== 'progress' ||
          grant.failure !== 'blocked' ||
          !store.db
            .prepare(
              `SELECT 1 FROM chief_thread_events e
               WHERE e.thread_id=? AND e.kind='budget-authorized'
               AND json_extract(e.data_json,'$.dispatch')=?
               AND json_extract(e.data_json,'$.via')='ui-grant'
               AND e.id > (SELECT MAX(id) FROM chief_thread_events WHERE thread_id=? AND kind='worker-failed'
                 AND json_extract(data_json,'$.dispatchId')=?)`,
            )
            .get(threadId, row.dispatch_id, threadId, row.dispatch_id)
        )
          return false;
      }
      const active = store.db
        .prepare(
          "SELECT scope_json FROM chief_threads WHERE repo_id=? AND id<>? AND (operation IS NOT NULL OR status IN ('running','starting','queued'))",
        )
        .all(repo.id, threadId);
      return (
        !active.some(t =>
          scopesOverlap(paths, JSON.parse(String(t.scope_json))),
        ) &&
        (isConfiguredVerifyCommand(repo.verifyCommand)
          ? (repo.verifyCommandRevision ?? 0) > 0
          : !!plan.initial)
      );
    } catch {
      return false;
    }
  }
  if (tool === 'thread_search_history')
    return (
      only('query', 'repoId', 'limit', 'status') &&
      (args.repoId === undefined || args.repoId === session.repoId) &&
      typeof args.query === 'string' &&
      (args.status === undefined || typeof args.status === 'string') &&
      (args.limit === undefined ||
        (typeof args.limit === 'number' &&
          Number.isInteger(args.limit) &&
          args.limit >= 1 &&
          args.limit <= 50))
    );
  if (
    (tool === 'repo_inspect' || tool === 'workspace_probe_repo') &&
    args.repoId === session.repoId &&
    only('repoId', 'focusQuery') &&
    (args.focusQuery === undefined || typeof args.focusQuery === 'string')
  )
    return true;
  if (tool === 'repo_inspect' || tool === 'thread_list_status')
    return projectControlOperation(tool, args, session);
  if (
    tool === 'bot_wake' ||
    tool === 'bot_message' ||
    tool === 'thread_spawn'
  ) {
    if (
      (args.repoId !== session.repoId &&
        (tool === 'thread_spawn' || args.repoId !== undefined)) ||
      typeof bot !== 'string' ||
      ![
        'pm-analyst',
        'architect-lead',
        'qa-visual-verifier',
        'independent-critic',
        'core-builder',
      ].includes(bot) ||
      !scope.enabled(bot)
    )
      return false;
    if (
      args.projectPath !== undefined &&
      (typeof args.projectPath !== 'string' ||
        !isAbsolute(args.projectPath) ||
        relative(session.workspacePath, args.projectPath) !== '' ||
        args.projectPath.split(/[\\/]/).includes('..'))
    )
      return false;
    if (
      tool === 'bot_message' &&
      args.readOnly !== undefined &&
      (typeof args.readOnly !== 'boolean' ||
        (args.readOnly &&
          (args.repoId !== session.repoId ||
            args.projectPath !== undefined ||
            args.cliId !== undefined ||
            args.model !== undefined)))
    )
      return false;
    if (args.cliId !== undefined || args.model !== undefined) {
      if (!scope.sameRoute?.(bot, args.cliId, args.model)) return false;
      args = {...args};
      delete args.cliId;
      delete args.model;
    }
    if (tool === 'bot_wake') return only('botId', 'repoId', 'projectPath');
    if (tool === 'bot_message')
      return (
        only(
          'botId',
          'repoId',
          'projectPath',
          'message',
          'waitForReply',
          'readOnly',
          'evidenceThreadId',
        ) &&
        (args.evidenceThreadId === undefined ||
          (args.readOnly === true &&
            typeof args.evidenceThreadId === 'string' &&
            !!args.evidenceThreadId)) &&
        typeof args.message === 'string' &&
        !!args.message.trim() &&
        (args.waitForReply === undefined ||
          typeof args.waitForReply === 'boolean')
      );
    if (projectControlOperation(tool, args, session)) return true;
    if (
      args.threadKind !== 'engineering' ||
      args.autoStart !== true ||
      typeof args.title !== 'string' ||
      typeof args.goal !== 'string'
    )
      return false;
    if (
      args.priority !== undefined &&
      !['low', 'medium', 'high', 'urgent'].some(p => p === args.priority)
    )
      return false;
    if (args.mode !== undefined && args.mode !== 'single_worker') return false;
    if (args.sessionId !== undefined && args.sessionId !== session.id)
      return false;
    const records = scope.workflows();
    if (args.orchTaskId !== undefined) {
      if (
        bot !== 'core-builder' ||
        typeof args.orchTaskId !== 'string' ||
        !only(
          'repoId',
          'botId',
          'threadKind',
          'title',
          'goal',
          'autoStart',
          'orchTaskId',
          'priority',
          'mode',
          'sessionId',
          'assignments',
        )
      )
        return false;
      const {orchTaskId, assignments} =
        chiefToolSchemas.thread_spawn.parse(args);
      const ref = assignments?.[0];
      const matches = records.filter(
        w =>
          w.status === 'handed_off' &&
          w.freezeManifest &&
          w.integrity?.ok &&
          (!w.repoId || w.repoId === session.repoId) &&
          !relative(session.workspacePath, w.workspacePath) &&
          (!w.userInput || w.userInput.sessionId === session.id) &&
          !!orchTaskId &&
          w.handedOffTaskIds.includes(orchTaskId) &&
          w.taskBindings?.some(
            t =>
              t.taskId === orchTaskId &&
              t.frozenAt === w.freezeManifest?.frozenAt &&
              (!assignments ||
                (assignments.length === 1 &&
                  ref?.workflowId === w.id &&
                  ref.code === t.code)),
          ),
      );
      const [workflow] = matches;
      return (
        !!workflow &&
        matches.length === 1 &&
        inWorkflowScope(store, session.id, session.repoId)(workflow) &&
        !!scope.verifyFrozen?.(workflow.id) &&
        !!scope.ownsFrozenTask?.(args.orchTaskId, bot)
      );
    }
    if (args.assignments !== undefined) {
      if (
        !only(
          'repoId',
          'botId',
          'threadKind',
          'title',
          'goal',
          'autoStart',
          'assignments',
          'mode',
          'priority',
          'sessionId',
        )
      )
        return false;
      const request = chiefToolSchemas.thread_spawn.parse(args);
      return !!request.assignments?.every(ref => {
        if (
          ref.correction &&
          !routineOperation(
            'thread_steer',
            {
              threadId: ref.correction.threadId,
              instruction: ref.correction.instruction,
              action: 'continue',
            },
            session,
            scope,
            store,
          )
        )
          return false;
        const workflow = records.find(w => w.id === ref.workflowId);
        return (
          !!workflow &&
          localTaskPlan(workflow).some(
            t => t.code === ref.code && t.owner === bot && t.paths.length,
          )
        );
      });
    }
    if (
      !only(
        'repoId',
        'botId',
        'threadKind',
        'title',
        'goal',
        'autoStart',
        'targetFiles',
        'priority',
        'mode',
        'sessionId',
      ) ||
      !Array.isArray(args.targetFiles) ||
      !args.targetFiles.every(f => typeof f === 'string')
    )
      return false;
    const draft = draftDocumentWorkflow(records, args.targetFiles);
    return !!draft && draftAuthorScope(draft, bot, args.targetFiles);
  }
  if (tool !== 'spec_workflow_run') return false;
  const change = args.changeId;
  if (
    change !== undefined &&
    (typeof change !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(change))
  )
    return false;
  if (args.action === 'ground')
    return (
      only(
        'action',
        'changeId',
        'rawRequest',
        'nonGoals',
        'extraGuidance',
        'requirements',
      ) &&
      draftRequirements(args.requirements) &&
      (args.extraGuidance === undefined ||
        (typeof args.extraGuidance === 'string' &&
          args.extraGuidance.length <= 4000 &&
          !args.extraGuidance.includes('\0'))) &&
      (args.nonGoals === undefined ||
        (Array.isArray(args.nonGoals) &&
          args.nonGoals.length <= 40 &&
          args.nonGoals.every(
            v => typeof v === 'string' && v.length <= 1000,
          ))) &&
      typeof change === 'string' &&
      (args.rawRequest === undefined || typeof args.rawRequest === 'string')
    );
  const records = scope.workflows();
  const validReviewFields =
    (args.extraGuidance === undefined ||
      (typeof args.extraGuidance === 'string' &&
        args.extraGuidance.length <= 4000 &&
        !args.extraGuidance.includes('\0'))) &&
    (args.reviewStage === undefined ||
      ['spec', 'full', 'tasks_and_test'].some(s => s === args.reviewStage));
  if (args.action === 'status' || args.action === 'start')
    return (
      (args.action === 'status' ||
        typeof args.workflowId === 'string' ||
        typeof change === 'string') &&
      validReviewFields &&
      (args.sourcePage === undefined ||
        (args.action === 'status' &&
          typeof args.workflowId === 'string' &&
          typeof args.sourcePage === 'number' &&
          Number.isSafeInteger(args.sourcePage) &&
          args.sourcePage > 0)) &&
      only(
        'sourcePage',
        'action',
        'workflowId',
        'changeId',
        'reviewStage',
        'extraGuidance',
      ) &&
      ((args.workflowId === undefined && change === undefined) ||
        records.some(
          w =>
            (args.workflowId === undefined || w.id === args.workflowId) &&
            (change === undefined || w.changeId === change),
        ))
    );
  const wf = records.find(w => w.id === args.workflowId);
  if (
    wf?.freezeManifest &&
    wf.status === 'handed_off' &&
    wf.humanConfirmed &&
    wf.repoId === session.repoId &&
    wf.userInput?.sessionId === session.id &&
    args.action === 'freeze' &&
    only('action', 'workflowId') &&
    !relative(session.workspacePath, wf.workspacePath) &&
    inWorkflowScope(store, session.id, session.repoId)(wf) &&
    scope.verifyFrozen?.(wf.id)
  ) {
    const stale = staleTaskBindings(store.db, wf);
    return (
      stale.length > 0 &&
      stale.every(
        p =>
          !p.active &&
          p.session_id === session.id &&
          p.channel_id === wf.userInput?.channelId &&
          typeof p.card === 'string' &&
          scope.ownsFrozenTask?.(p.card),
      )
    );
  }
  if (
    !wf ||
    wf.freezeManifest ||
    (change !== undefined && change !== wf.changeId)
  )
    return false;
  switch (args.action) {
    case 'adjudicate':
      if (
        !only('action', 'workflowId', 'reviewDigest', 'verdict', 'findings') ||
        !scope.enabled('chief-supervisor') ||
        scope.repairDecision?.(wf) ||
        relative(session.workspacePath, wf.workspacePath) ||
        wf.repoId !== session.repoId ||
        (wf.userInput && wf.userInput.sessionId !== session.id) ||
        !inWorkflowScope(store, session.id, session.repoId)(wf) ||
        !availableWorkflow(wf)
      )
        return false;
      try {
        return !!readChiefDecision(wf, args);
      } catch {
        return false;
      }
    case 'compile_cards':
      if (
        !only('action', 'workflowId', 'changeId', 'documentDigest') ||
        !scope.enabled('architect-lead') ||
        !scope.enabled('chief-supervisor') ||
        relative(session.workspacePath, wf.workspacePath) ||
        (wf.repoId && wf.repoId !== session.repoId) ||
        (wf.userInput && wf.userInput.sessionId !== session.id) ||
        !inWorkflowScope(store, session.id, session.repoId)(wf) ||
        !availableWorkflow(wf)
      )
        return false;
      try {
        return currentCardCompilation(
          wf,
          args.documentDigest,
          scope.repairDecision?.(wf),
        );
      } catch {
        return false;
      }
    case 'freeze':
      return (
        only('action', 'workflowId', 'changeId') &&
        (wf.status === 'ready_to_freeze' ||
          (wf.status === 'awaiting_human' &&
            wf.reviewRounds.at(-1)?.outcome === 'approved' &&
            wf.consistencyReport?.ok === true))
      );
    case 'review':
      return (
        only(
          'action',
          'workflowId',
          'changeId',
          'reviewStage',
          'extraGuidance',
        ) && validReviewFields
      );
    case 'revise': {
      if (args.recordUserInput === true)
        return (
          only('action', 'workflowId', 'recordUserInput') &&
          wf.repoId === session.repoId &&
          wf.userInput?.sessionId === session.id &&
          scope.enabled('chief-supervisor')
        );
      if ('acceptancePlan' in args)
        return (
          only('action', 'workflowId', 'changeId', 'acceptancePlan') &&
          (!wf.repoId || wf.repoId === session.repoId) &&
          scope.enabled('chief-supervisor') &&
          scope.enabled('qa-visual-verifier') &&
          validDraft(wf, args.acceptancePlan)
        );
      const fixes = args.resolveFindings;
      return (
        only(
          'action',
          'workflowId',
          'changeId',
          'resolveFindings',
          'bumpVersion',
          'reviewStage',
          'extraGuidance',
        ) &&
        validReviewFields &&
        (args.bumpVersion === undefined ||
          typeof args.bumpVersion === 'boolean') &&
        (fixes === undefined ||
          (!!fixes &&
            typeof fixes === 'object' &&
            !Array.isArray(fixes) &&
            Object.keys(fixes).length <= 50 &&
            Object.entries(fixes).every(
              ([id, v]) =>
                typeof v === 'string' &&
                !!v.trim() &&
                v.length <= 4000 &&
                !v.includes('\0') &&
                (wf.critiqueFindings.some(f => f.id === id) ||
                  /^CRIT-R\d+-\d+$/.test(id)),
            )))
      );
    }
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
  auto?: AutoScope,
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
  const initial =
    auto && singleProject ? projectDirectoryIdentity(store, session) : null;
  const canUseAuto = () => {
    if (!initial) return false;
    const current = projectDirectoryIdentity(store, session);
    return (
      current?.directoryId === initial.directoryId &&
      current.root === initial.root &&
      (!store.getMeta('project-host-control-v1:' + session.repoId) || !!grant())
    );
  };
  function integratedOutput(file: string, requireStart = false) {
    const project = session.repoId;
    if (!auto || !project) return;
    const workflows = auto
      .workflows()
      .filter(
        w =>
          w.status === 'handed_off' &&
          w.repoId === project &&
          w.userInput?.sessionId === session.id &&
          !relative(w.workspacePath, session.workspacePath),
      );
    const wf = workflows.length === 1 ? workflows[0] : undefined;
    if (
      !wf?.integrity?.ok ||
      !wf.freezeManifest ||
      !wf.taskBindings?.length ||
      !auto.verifyFrozen?.(wf.id)
    )
      return;
    const repo = store.getRepository(project);
    if (!repo) return;
    for (const task of wf.taskBindings) {
      if (
        task.frozenAt !== wf.freezeManifest.frozenAt ||
        !wf.handedOffTaskIds.includes(task.taskId)
      )
        continue;
      const owner = frozenDispatch(
        store.db,
        session.id,
        project,
        wf.id,
        task.taskId,
      );
      if (!owner) continue;
      const scope = JSON.parse(String(owner.scope_json));
      if (!Array.isArray(scope) || !scope.includes(file)) continue;
      const plan = frozenExecution(wf, task.taskId, scope, repo.verifyCommand);
      const bound = boundTaskExecution(store, session.id, {
        ...task,
        workflowId: wf.id,
      });
      if (
        !bound?.receipt ||
        bound.id !== owner.id ||
        (requireStart && plan.entry?.scripts?.start !== 'node ' + file) ||
        plan.fingerprint !== owner.fingerprint ||
        !plan.task.scope?.includes(file) ||
        !auto.ownsFrozenTask?.(task.taskId, plan.task.owner)
      )
        return;
      const state = integrationState(
        store,
        repo.id,
        session.id,
        plan,
        repo.verifyCommandRevision ?? 0,
        repo.verifyCommand,
      );
      const cp = state.checkpoints.filter(c => c.taskId === task.taskId).at(-1);
      if (
        cp?.tree === bound.receipt.tree &&
        cp.commit === bound.receipt.commitSha
      )
        return {file, tree: cp.tree};
    }
    return;
  }
  function review(tool: string, raw: Args) {
    if (tool !== 'review_read_file' && tool !== 'review_list_directory') return;
    const {path, start} = raw;
    if (typeof path !== 'string') return 'blocked';
    const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '');
    const directory = tool === 'review_list_directory';
    const rootListing = directory && path === '.';
    const scriptsListing = directory && path === 'scripts';
    if (!rootListing && !isSafeRelativeFilePath(normalized)) return 'blocked';
    if (!auto) return;
    const archive = /^artifacts\/verification\/task-([\w.-]+)(?:\/|$)/.exec(
      normalized,
    );
    const managed = /^docs\/changes\//i.test(normalized);
    const source = /^(?:src|tests?)(?:\/|$)/.test(normalized);
    const manifest =
      !directory &&
      (normalized === 'package.json' || normalized === 'README.md');
    const startCandidate =
      !directory &&
      /^[\w-]+\.[cm]?js$/.test(normalized) &&
      permittedSource(normalized) &&
      !/(?:^|[._-])(?:env|private|auth|credentials?|cookies?|keys?|tokens?)(?:[._-]|$)/i.test(
        normalized,
      );
    if (
      !rootListing &&
      !scriptsListing &&
      !managed &&
      !source &&
      !manifest &&
      !startCandidate &&
      !archive
    )
      return;
    if (
      !canUseAuto() ||
      (!rootListing && !isSafeRelativeFilePath(path)) ||
      !validReviewFilter(tool, raw) ||
      Object.keys(raw).some(
        k => !['path', 'start', 'description', 'lines', 'contains'].includes(k),
      ) ||
      (raw.description !== undefined && typeof raw.description !== 'string') ||
      (start !== undefined &&
        (typeof start !== 'number' ||
          !Number.isSafeInteger(start) ||
          start < 1))
    )
      return 'blocked';
    if (archive) {
      if (!session.repoId) return 'blocked';
      const workflows = auto
        .workflows()
        .filter(inWorkflowScope(store, session.id, session.repoId))
        .filter(
          w =>
            w.repoId === session.repoId &&
            w.status === 'handed_off' &&
            w.userInput?.sessionId === session.id &&
            !relative(session.workspacePath, w.workspacePath),
        );
      const wf = workflows.length === 1 ? workflows[0] : undefined;
      const binding = wf?.taskBindings?.find(b => b.code === archive[1]);
      if (
        !wf?.integrity?.ok ||
        !wf.freezeManifest?.sourceDigest ||
        wf.userInput?.digest !== wf.freezeManifest.sourceDigest ||
        !binding ||
        binding.frozenAt !== wf.freezeManifest.frozenAt ||
        !wf.handedOffTaskIds.includes(binding.taskId) ||
        !availableWorkflow(wf) ||
        !auto.verifyFrozen?.(wf.id) ||
        !auto.ownsFrozenTask?.(binding.taskId)
      )
        return 'blocked';
      try {
        return (
          browserArchiveTarget(
            store,
            session.id,
            wf,
            binding.code,
            path,
            directory,
          ) ?? 'blocked'
        );
      } catch {
        return 'blocked';
      }
    }
    if (rootListing) return 'allowed';
    if (scriptsListing) {
      const entry = projectEntry(session.workspacePath, path, true);
      if (entry === 'unsafe') return 'blocked';
      return entry === 'missing' ? 'missing' : undefined;
    }
    if (startCandidate) {
      if (projectEntry(session.workspacePath, path, false) === 'unsafe')
        return 'blocked';
      return integratedOutput(path, true);
    }
    if (manifest) {
      const entry = projectEntry(session.workspacePath, path, false);
      if (entry !== 'unsafe') {
        const target = integratedOutput(path);
        if (target) return target;
      }
      if (entry !== 'available')
        return entry === 'missing' ? 'missing' : 'blocked';
      return;
    }
    if (source) {
      if (
        !permittedBuildPath(path) ||
        !/^[\p{L}\d_./-]+$/u.test(path) ||
        /(?:^|[./_-])(?:api[-_]?keys?|secrets?|passwords?|tokens?|credentials?|cookies?|keys?|private|auth|env)(?:[./_-]|$)/i.test(
          path,
        )
      )
        return 'blocked';
      const entry = projectEntry(session.workspacePath, path, directory);
      if (
        !directory &&
        entry !== 'unsafe' &&
        permittedSource(path) &&
        !/\.json$/i.test(path)
      ) {
        const target = integratedOutput(path);
        if (target) return target;
      }
      if (entry === 'missing') return 'missing';
      if (entry !== 'available') return 'blocked';
      if (!directory && (!permittedSource(path) || /\.json$/i.test(path)))
        return;
      return 'allowed';
    }
    const [, , change, ...rest] = path.split('/');
    const file = rest.join('/');
    if (
      directory
        ? !/^(?:specs(?:\/[\w-]+)?|tasks)?$/.test(file)
        : !/^(?:(?:proposal|prd|design|spec|tasks|test|evidence|constraints|context|decisions|handoff)\.md|specs\/[\w-]+\/spec\.md|tasks\/T[\w.-]+\.md)$/.test(
            file,
          )
    )
      return 'blocked';
    const w = auto
      .workflows()
      .filter(inWorkflowScope(store, session.id, session.repoId))
      .find(
        w =>
          w.changeId === change &&
          !relative(session.workspacePath, w.workspacePath),
      );
    if (
      !w ||
      !availableWorkflow(w) ||
      !packageEntry(w.workspacePath, path, directory) ||
      (w.freezeManifest
        ? !(
            ['frozen', 'handed_off'].includes(w.status) &&
            w.integrity?.ok &&
            w.freezeManifest.files.some(f =>
              directory ? f.relPath.startsWith(path + '/') : f.relPath === path,
            ) &&
            auto.verifyFrozen?.(w.id)
          )
        : !(
            [
              'drafting',
              'reviewing',
              'changes_requested',
              'awaiting_human',
              'ready_to_freeze',
            ].includes(w.status) &&
            (directory ||
              w.generatedFiles.includes(path) ||
              isDraftDocumentPath(w.changeId, path))
          ))
    )
      return 'blocked';
    return 'allowed';
  }
  const missingSystemInputs = (tool: string, args: Args) => {
    if (
      tool !== 'qa_acceptance_run' ||
      (args.mode !== undefined && args.mode !== 'run') ||
      !auto ||
      !canUseAuto() ||
      !session.repoId
    )
      return;
    const project = session.repoId;
    const workflows = auto
      .workflows()
      .filter(
        w =>
          w.status === 'handed_off' &&
          w.repoId === project &&
          w.userInput?.sessionId === session.id &&
          !relative(session.workspacePath, w.workspacePath) &&
          (args.workflowId === undefined || args.workflowId === w.id),
      );
    const wf = workflows.length === 1 ? workflows[0] : undefined;
    if (
      !wf?.freezeManifest ||
      !wf.integrity?.ok ||
      !wf.taskBindings?.length ||
      !wf.taskBindings.every(
        t =>
          t.frozenAt === wf.freezeManifest?.frozenAt &&
          wf.handedOffTaskIds.includes(t.taskId),
      ) ||
      !store.db
        .prepare(
          'SELECT 1 FROM orch_coding_budget WHERE project=? AND workflow=?',
        )
        .get(project, wf.id)
    )
      return;
    return wf.taskBindings.flatMap(t => {
      const dispatch = frozenDispatch(
        store.db,
        session.id,
        project,
        wf.id,
        t.taskId,
      );
      const bound = boundTaskExecution(store, session.id, {
        ...t,
        workflowId: wf.id,
      });
      return dispatch?.status === 'completed' &&
        dispatch.task_status === 'completed' &&
        bound?.receipt &&
        bound.id === dispatch.id
        ? []
        : [t.code];
    });
  };
  const recoveryStop = (tool: string, args: Args) => {
    if (
      (tool !== 'thread_resume' &&
        !(tool === 'thread_steer' && args.action === 'continue')) ||
      typeof args.threadId !== 'string' ||
      !auto ||
      !canUseAuto()
    )
      return;
    const task = store.db
      .prepare(
        `SELECT t.orca_task_id id,d.status FROM v4_visible_chief_threads t
       JOIN orch_dispatches d ON d.id=t.dispatch_id AND d.task_id=t.orca_task_id
       JOIN orch_runs r ON r.id=d.run_id AND r.session_id=t.session_id
       WHERE t.id=? AND t.session_id=? AND t.source_session_id=? AND t.repo_id=?
         AND t.thread_kind='engineering' AND t.operation IS NULL AND r.status='active'
         AND ((t.status='failed' AND d.status='failed') OR (t.status='ready' AND d.status='completed'))`,
      )
      .get(args.threadId, session.id, session.id, session.repoId);
    if (!task) return;
    const reason = codingBudget(store.db, String(task.id))?.reason;
    if (task.status === 'completed' && reason !== 'RESOURCE_LIMIT') return;
    if (
      (task.status === 'completed' || task.status === 'failed') &&
      tool === 'thread_resume' &&
      session.id &&
      auto.acceptance &&
      typeof args.instruction === 'string' &&
      args.instruction.trim()
    ) {
      const directed = failedIntegratedNode(
        store,
        session.id,
        args.threadId,
        auto.acceptance,
      );
      if (
        (task.status === 'completed' ||
          (task.status === 'failed' && directed?.system?.observationRetry)) &&
        directed?.system?.testExtension?.paired &&
        directed.system.testExtension.taskId === task.id
      )
        return;
      if (
        directed?.system?.restriction?.taskId === task.id &&
        (task.status === 'completed' || directed?.system?.contextRetry)
      )
        return;
    }
    return reason;
  };
  const invalidLocalAssignment = (tool: string, args: Args) => {
    if (
      tool !== 'thread_spawn' ||
      !auto ||
      !canUseAuto() ||
      args.repoId !== session.repoId ||
      args.orchTaskId ||
      !Array.isArray(args.assignments)
    )
      return false;
    const records = auto.workflows();
    return args.assignments.some(ref => {
      const wf = records.find(w => w.id === ref?.workflowId);
      return wf && !localTaskPlan(wf).some(task => task.code === ref.code);
    });
  };
  function pausedDraftConsultation(tool: string, args: Args) {
    if (
      tool !== 'group_convene' ||
      !auto?.sourcePostId ||
      !auto.channelId ||
      !canUseAuto() ||
      args.repoId !== session.repoId ||
      args.projectPath !== undefined ||
      typeof args.initialMessage !== 'string' ||
      !Array.isArray(args.memberBotIds) ||
      !args.memberBotIds.includes('independent-critic') ||
      !auto.enabled('independent-critic')
    )
      return;
    const held = store.db
      .prepare(
        `
      SELECT t.id, json_extract(e.data_json,'$.workflowId') AS workflow,
        json_extract(e.data_json,'$.pausedDraft') AS file
      FROM v4_visible_chief_threads t
      JOIN chief_thread_events e ON e.id=(SELECT max(id) FROM chief_thread_events WHERE thread_id=t.id)
      WHERE t.session_id=? AND t.source_session_id=t.session_id AND t.repo_id=?
        AND t.channel_id=? AND t.source_post_id=? AND t.status='paused'
        AND t.thread_kind='engineering' AND t.mode='single_worker' AND t.operation IS NULL
        AND e.kind='route-blocked' AND json_extract(e.data_json,'$.sourcePostId')=t.source_post_id
        AND json_extract(e.data_json,'$.effect')='freeze_and_consult_critic'
        AND json_extract(e.data_json,'$.reasonCodes')='["repeated_error_fingerprint"]'
        AND t.scope_json=json_array(json_extract(e.data_json,'$.pausedDraft'))
      ORDER BY e.id DESC`,
      )
      .all(session.id, session.repoId, auto.channelId, auto.sourcePostId);
    for (const row of held) {
      const file = row.file;
      if (
        typeof file !== 'string' ||
        !args.initialMessage.replaceAll('\\', '/').includes(file)
      )
        continue;
      const wf = draftDocumentWorkflow(
        auto
          .workflows()
          .filter(w => w.repoId === session.repoId && w.id === row.workflow),
        [file],
      );
      if (wf) return {workflowId: wf.id, threadId: String(row.id), file};
    }
  }
  const blockedReview = (tool: string, args: Args) => {
    const decision = review(tool, args);
    return (
      decision === 'blocked' ||
      decision === 'missing' ||
      !!pausedDraftConsultation(tool, args) ||
      !!recoveryStop(tool, args) ||
      invalidLocalAssignment(tool, args)
    );
  };
  const autonomous = (tool: string, raw: Args) => {
    const decision = review(tool, raw);
    if (decision)
      return (
        decision === 'allowed' ||
        (typeof decision === 'object' && 'archive' in decision)
      );
    const args = {...raw};
    if (typeof args.description === 'string') delete args.description;
    return (
      (auto &&
        canUseAuto() &&
        routineOperation(tool, args, session, auto, store)) ||
      tool === 'plan_update' ||
      tool === 'decision_ask' ||
      (Boolean(grant()) &&
        (projectControlOperation(tool, args, session) ||
          (tool === 'spec_workflow_run' &&
            args.action === 'freeze' &&
            explicitFreezeTarget !== undefined &&
            args.workflowId === explicitFreezeTarget &&
            Object.keys(args).every(
              k => k === 'action' || k === 'workflowId',
            )) ||
          (tool === 'spec_workflow_run' &&
            args.action === 'status' &&
            Object.keys(args).every(k =>
              ['action', 'workflowId', 'changeId'].includes(k),
            ) &&
            (args.workflowId === undefined ||
              typeof args.workflowId === 'string') &&
            (args.changeId === undefined ||
              typeof args.changeId === 'string') &&
            statusOnlyReadsRecords?.(args.workflowId, args.changeId) ===
              true) ||
          (tool === 'spec_workflow_run' &&
            args.action === 'ground' &&
            typeof args.changeId === 'string' &&
            Object.keys(args).every(k =>
              ['action', 'changeId', 'rawRequest'].includes(k),
            ) &&
            existingDraft?.(args.changeId) === true)))
    );
  };
  const waiting = new Set<string>();
  const executing = new Set<symbol>();
  let notify: WaitListener | undefined;
  const report = () => notify?.(waiting.size > 0, executing.size > 0);
  return {
    observeWait(listener: WaitListener) {
      notify = listener;
      report();
    },
    setExecuting(id: symbol, active: boolean) {
      if (active) executing.add(id);
      else executing.delete(id);
      report();
    },
    setWaiting(id: string, pending: boolean) {
      if (pending) waiting.add(id);
      else waiting.delete(id);
      report();
    },
    autonomous,
    normalizeDispatch(tool: string, args: Args) {
      if (
        tool === 'thread_steer' &&
        args.action === 'continue' &&
        args.senderKind === 'human'
      ) {
        const senderName = auto?.coordinatorName?.();
        const coordinator = {...args, senderKind: 'bot', senderName};
        if (
          !senderName ||
          args.senderName !== senderName ||
          !autonomous(tool, coordinator)
        )
          throw Error(
            'Invalid sender. A coordinator cannot act as a human. Use the registered author thread with action, threadId and instruction only.',
          );
        return coordinator;
      }
      if (tool === 'spec_workflow_run' && 'repoId' in args) {
        if (!session.repoId || args.repoId !== session.repoId)
          throw Error('Mismatched repoId. Use the current project only.');
        args = {...args};
        delete args.repoId;
      }
      if (
        tool === 'spec_workflow_run' &&
        args.action === 'adjudicate' &&
        auto &&
        canUseAuto()
      ) {
        const wf = auto.workflows().find(w => w.id === args.workflowId);
        if (
          wf &&
          wf.repoId === session.repoId &&
          !relative(session.workspacePath, wf.workspacePath) &&
          (!wf.userInput || wf.userInput.sessionId === session.id) &&
          inWorkflowScope(store, session.id, session.repoId)(wf) &&
          availableWorkflow(wf)
        )
          readChiefDecision(wf, args);
      }
      if (tool === 'spec_workflow_run' && args.action === 'ground') {
        if (
          typeof args.changeId !== 'string' ||
          !/^[a-z0-9][a-z0-9_-]{1,80}$/i.test(args.changeId)
        )
          throw Error(
            'INVALID_CHANGE_ID: No workflow started. Use a short ASCII changeId (2-81 letters, digits, hyphens or underscores starting with a letter or digit). Keep the original request unchanged.',
          );
        validateChangeId(args.changeId);
      }
      if (
        tool === 'spec_workflow_run' &&
        args.action === 'ground' &&
        'acceptancePlan' in args
      )
        throw Error(
          'PREMATURE_ACCEPTANCE_PLAN: No workflow started. Retry ground with action and changeId only. The host binds the original user post. Register the plan separately with revise after QA publishes test.md.',
        );
      if (
        tool === 'thread_spawn' &&
        args.botId === 'core-builder' &&
        typeof args.orchTaskId === 'string' &&
        store.db
          .prepare(
            `SELECT 1 FROM orch_tasks t JOIN orch_runs r ON r.id=t.run_id
          JOIN orch_task_quality q ON q.task_id=t.id
          WHERE t.id=? AND r.session_id=? AND json_extract(q.binding_json,'$.stage') IN ('review','system','integration','module')`,
          )
          .get(args.orchTaskId, session.id)
      )
        throw Error(
          'VERIFICATION_TASK_READ_ONLY: No worker started. This ID belongs to verification. Do not assign it to a developer or reopen the specification. Use only the active repair.threadId from the current finding, or wait for an existing recovery decision if there is no such target.',
        );
      if (
        tool === 'qa_acceptance_run' &&
        args.mode === 'node' &&
        args.retryRunId !== undefined
      ) {
        const {retryRunId, ...node} = args;
        if (
          typeof retryRunId !== 'string' ||
          typeof args.workflowId !== 'string' ||
          !currentSystemRun(store, session.id, args.workflowId, retryRunId)
        )
          throw Error(
            '不匹配的系统验收运行。节点复核请仅传当前 workflowId、taskId 和 mode=node。',
          );
        return node;
      }
      if (
        tool === 'thread_verify_claim' &&
        typeof args.threadId === 'string' &&
        (args.outputs !== undefined ||
          args.readFiles !== undefined ||
          args.buildRoot !== undefined) &&
        store.db
          .prepare(
            `SELECT 1 FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
          WHERE e.kind='frozen-task-binding' AND t.id=? AND t.repo_id=? AND t.session_id=? AND t.source_session_id=?`,
          )
          .get(args.threadId, session.repoId, session.id, session.id)
      ) {
        if (!autonomous(tool, args))
          throw Error(
            'FROZEN_CHECK_REQUIRED: No command ran. Use the registered task command on the integrated tree without local publication fields. For a citation error retry qa_acceptance_run mode=node.',
          );
        const claim = {...args};
        delete claim.outputs;
        delete claim.readFiles;
        return claim;
      }
      if (
        tool !== 'thread_spawn' ||
        args.orchTaskId === undefined ||
        args.assignments === undefined
      )
        return args;
      if (!autonomous(tool, args))
        throw Error(
          'MIXED_DISPATCH: No work started. Check the current workflow and owner. For a frozen handoff use only orchTaskId. Omit assignments, targetFiles and runtime overrides.',
        );
      const canonical = {...args};
      delete canonical.assignments;
      return canonical;
    },
    blockedReview,
    pausedDraftConsultation,
    invalidLocalAssignment,
    reviewTarget(tool: string, args: Args) {
      if (tool !== 'review_read_file' && tool !== 'review_list_directory')
        return;
      const result = review(tool, args);
      return typeof result === 'object' ? result : undefined;
    },
    missingSystemInputs,
    recoveryStop,
    visibleEntry(parent: unknown, path: string, directory: boolean) {
      if (
        auto &&
        typeof parent === 'string' &&
        parent.startsWith('artifacts/verification/task-')
      ) {
        const scope = review('review_list_directory', {path: parent});
        return (
          typeof scope === 'object' &&
          'archive' in scope &&
          !!scope.entries?.includes(path + (directory ? '/' : ''))
        );
      }
      if (parent === '.' && auto) {
        if (
          !canUseAuto() ||
          !(
            directory
              ? /^(?:docs|src|tests?)$/
              : /^(?:package\.json|README\.md)$/i
          ).test(path) ||
          projectEntry(session.workspacePath, path, directory) !== 'available'
        )
          return false;
      }
      return !blockedReview(
        directory ? 'review_list_directory' : 'review_read_file',
        {path},
      );
    },
    missingReview: (tool: string, args: Args) =>
      typeof args.path === 'string' && review(tool, args) === 'missing',
    approvalContext,
    confirmed(tool: string, args: Args) {
      receipts.push({
        key: key(tool, args),
        revision: approvalContext(),
        expires: Date.now() + 90_000,
      });
    },
    consume(tool: string, args: Args, onConfirmed?: () => void) {
      if (autonomous(tool, args)) return true;
      if (blockedReview(tool, args)) return false;
      const target = key(tool, args);
      const revision = approvalContext();
      const index = receipts.findIndex(
        r =>
          r.key === target && r.revision === revision && r.expires > Date.now(),
      );
      if (index < 0) return false;
      receipts.splice(index, 1);
      onConfirmed?.();
      return true;
    },
  };
}
