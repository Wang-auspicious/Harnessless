import {
  SchemaError,
  dslArray,
  dslInteger,
  dslBoolean,
  dslChoice,
  dslIdentifier,
  dslObject,
  dslOptional,
  dslString,
  type Schema,
  type Validated,
} from '../core/schema-dsl.ts';

function dslExactString(max: number, min = 0): Schema<string> {
  return {
    json: {type: 'string', maxLength: max, minLength: min},
    parse(value, path = '$') {
      if (typeof value !== 'string') {
        throw new SchemaError(`${path}: expected string`);
      }
      if (value.length > max || value.length < min) {
        throw new SchemaError(`${path}: invalid text length (${min}..${max})`);
      }
      return value;
    },
  };
}

export const MAX_LOCAL_ASSIGNMENTS = 16;
const title = dslString(240, 1);
const goal = dslString(6000, 1);
const paths = dslArray(dslString(512, 1), 0, 48);
const mode = dslChoice('auto', 'single_worker', 'multi_agent');
const status = dslChoice('open', 'blocked', 'in_review', 'done');
const severity = dslChoice('critical', 'high', 'normal');
const routing = dslObject(
  {
    stage: dslChoice('recon', 'contract', 'implementation', 'certification'),
    taskKind: dslOptional(
      dslChoice(
        'feature',
        'bugfix',
        'protocol_core',
        'refactor',
        'db_migration',
      ),
    ),
    sharedPrivateState: dslOptional(dslBoolean),
    oneWayDoor: dslOptional(dslBoolean),
    contractFiles: dslOptional(paths),
  },
  ['taskKind', 'sharedPrivateState', 'oneWayDoor', 'contractFiles'],
);
const subtask = dslObject(
  {
    role: title,
    botId: dslIdentifier,
    title,
    goal,
    fileScope: paths,
    readOnly: dslBoolean,
    estimatedSloc: dslOptional(dslInteger(1, 100000)),
  },
  ['estimatedSloc'],
);
const option = dslObject({id: dslIdentifier, label: title, tradeoff: goal});

export const chiefToolSchemas = {
  workspace_list_projects: dslObject({}),
  bot_list: dslObject({}),
  bot_wake: dslObject(
    {
      botId: dslIdentifier,
      cliId: dslOptional(dslString(32, 1)),
      model: dslOptional(dslString(160, 1)),
      modelChangeReason: dslOptional(dslString(500, 1)),
      thinkingLevel: dslOptional(dslChoice('low', 'medium', 'high', 'xhigh')),
      repoId: dslOptional(dslIdentifier),
      projectPath: dslOptional(dslString(512, 1)),
    },
    [
      'cliId',
      'model',
      'modelChangeReason',
      'thinkingLevel',
      'repoId',
      'projectPath',
    ],
  ),
  bot_message: dslObject(
    {
      botId: dslIdentifier,
      message: goal,
      repoId: dslOptional(dslIdentifier),
      projectPath: dslOptional(dslString(512, 1)),
      cliId: dslOptional(dslString(32, 1)),
      model: dslOptional(dslString(160, 1)),
      modelChangeReason: dslOptional(dslString(500, 1)),
      thinkingLevel: dslOptional(dslChoice('low', 'medium', 'high', 'xhigh')),
      waitForReply: dslOptional(dslBoolean),
      evidenceThreadId: dslOptional(dslIdentifier),
      readOnly: dslOptional(dslBoolean),
    },
    [
      'repoId',
      'projectPath',
      'cliId',
      'model',
      'modelChangeReason',
      'thinkingLevel',
      'waitForReply',
      'readOnly',
      'evidenceThreadId',
    ],
  ),
  group_convene: dslObject(
    {
      name: title,
      memberBotIds: dslArray(dslIdentifier, 2, 8),
      repoId: dslOptional(dslIdentifier),
      projectPath: dslOptional(dslString(512, 1)),
      replyMode: dslOptional(dslChoice('all', 'mentions_only')),
      initialMessage: dslOptional(goal),
      waitForReplies: dslOptional(dslBoolean),
    },
    ['repoId', 'projectPath', 'replyMode', 'initialMessage', 'waitForReplies'],
  ),
  group_message: dslObject(
    {
      groupId: dslIdentifier,
      message: goal,
      waitForReplies: dslOptional(dslBoolean),
    },
    ['waitForReplies'],
  ),
  workspace_probe_repo: dslObject(
    {
      repoId: dslIdentifier,
      focusQuery: dslOptional(dslString(1500, 0)),
    },
    ['focusQuery'],
  ),
  thread_spawn: dslObject(
    {
      repoId: dslOptional(dslIdentifier),
      sessionId: dslOptional(dslIdentifier),
      botId: dslOptional(dslIdentifier),
      cliId: dslOptional(dslString(32, 1)),
      model: dslOptional(dslString(160, 1)),
      modelChangeReason: dslOptional(dslString(500, 1)),
      orchTaskId: dslOptional(dslIdentifier),
      assignments: dslOptional(
        dslArray(
          dslObject(
            {
              workflowId: dslIdentifier,
              code: dslString(80, 1, /^[\w-]+(?:\.[\w-]+)*$/),
              correction: dslOptional(
                dslObject({
                  threadId: dslIdentifier,
                  publication: dslInteger(1, Number.MAX_SAFE_INTEGER),
                  instruction: goal,
                }),
              ),
            },
            ['correction'],
          ),
          1,
          MAX_LOCAL_ASSIGNMENTS,
        ),
      ),
      threadKind: dslOptional(
        dslChoice('engineering', 'bot_task', 'research', 'conversation'),
      ),
      slot: dslOptional(dslString(80, 1)),
      title,
      goal,
      mode: dslOptional(mode),
      targetFiles: dslOptional(paths),
      priority: dslOptional(dslChoice('urgent', 'high', 'medium', 'low')),
      autoStart: dslOptional(dslBoolean),
      discussionOnly: dslOptional(dslBoolean),
    },
    [
      'repoId',
      'sessionId',
      'botId',
      'cliId',
      'model',
      'modelChangeReason',
      'orchTaskId',
      'assignments',
      'threadKind',
      'slot',
      'mode',
      'targetFiles',
      'priority',
      'autoStart',
      'discussionOnly',
    ],
  ),
  thread_list_status: dslObject(
    {
      sessionId: dslOptional(dslIdentifier),
    },
    ['sessionId'],
  ),
  thread_read_report: dslObject({
    dispatchId: dslIdentifier,
    offset: dslInteger(0, 2147483647),
  }),
  thread_search_history: dslObject(
    {
      query: dslString(240, 0),
      repoId: dslOptional(dslIdentifier),
      status: dslOptional(dslString(40, 1)),
      limit: dslOptional(dslInteger(1, 50)),
    },
    ['repoId', 'status', 'limit'],
  ),
  thread_resume: dslObject(
    {
      threadId: dslIdentifier,
      instruction: dslOptional(goal),
      readOnly: dslOptional(dslBoolean),
    },
    ['instruction', 'readOnly'],
  ),
  thread_mailbox_check: dslObject(
    {
      runId: dslOptional(dslIdentifier),
      claim: dslOptional(dslBoolean),
      limit: dslOptional(dslInteger(1, 50)),
    },
    ['runId', 'claim', 'limit'],
  ),
  thread_reply: dslObject(
    {
      messageId: dslIdentifier,
      replyBody: goal,
      ackDeliveryId: dslOptional(dslIdentifier),
    },
    ['ackDeliveryId'],
  ),
  thread_inspect_trace: dslObject(
    {
      threadId: dslIdentifier,
      kinds: dslOptional(dslArray(dslString(48, 1), 1, 12)),
      limit: dslOptional(dslInteger(1, 120)),
      includeNativeTailLines: dslOptional(dslInteger(0, 50)),
    },
    ['kinds', 'limit', 'includeNativeTailLines'],
  ),
  thread_inspect_diff: dslObject(
    {
      threadId: dslIdentifier,
      maxDiffChars: dslOptional(dslInteger(1, 32000)),
    },
    ['maxDiffChars'],
  ),
  thread_audit_turn: dslObject({
    threadId: dslIdentifier,
  }),
  thread_verify_claim: dslObject(
    {
      threadId: dslIdentifier,
      command: dslString(500, 1),
      buildRoot: dslOptional(dslString(200, 1)),
      readFiles: dslOptional(dslArray(dslString(200, 1), 1, 48)),
      outputs: dslOptional(dslArray(dslString(200, 1), 1, 32)),
      timeoutMs: dslOptional(dslInteger(1000, 120000)),
    },
    ['timeoutMs', 'outputs', 'buildRoot', 'readFiles'],
  ),
  thread_reassign: dslObject(
    {
      threadId: dslIdentifier,
      targetBotId: dslIdentifier,
      reason: goal,
      instruction: dslOptional(goal),
    },
    ['instruction'],
  ),
  project_supervision_pulse: dslObject(
    {
      repoId: dslOptional(dslIdentifier),
      sessionId: dslOptional(dslIdentifier),
      stallThresholdSec: dslOptional(dslInteger(30, 86400)),
    },
    ['repoId', 'sessionId', 'stallThresholdSec'],
  ),
  thread_steer: dslObject(
    {
      threadId: dslIdentifier,
      readOnly: dslOptional(dslBoolean),
      instruction: goal,
      action: dslChoice('continue', 'pause', 'rollback', 'switch_mode'),
      routing: dslOptional(routing),
      checkpointId: dslOptional(dslIdentifier),
      mode: dslOptional(mode),
      cliId: dslOptional(dslString(32, 1)),
      model: dslOptional(dslString(160, 1)),
      modelChangeReason: dslOptional(dslString(500, 1)),
      senderKind: dslOptional(dslChoice('human', 'bot')),
      senderName: dslOptional(dslString(120, 1)),
    },
    [
      'checkpointId',
      'readOnly',
      'mode',
      'routing',
      'cliId',
      'model',
      'modelChangeReason',
      'senderKind',
      'senderName',
    ],
  ),
  thread_fanout_subagents: dslObject(
    {
      threadId: dslIdentifier,
      subtasks: dslArray(subtask, 1, 12),
      routing: dslOptional(routing),
    },
    ['routing'],
  ),
  task_upsert: dslObject(
    {
      id: dslOptional(dslIdentifier),
      threadId: dslIdentifier,
      title,
      description: goal,
      status,
      priority: dslChoice('low', 'medium', 'high', 'urgent'),
      assigneeBotId: dslIdentifier,
      fileScope: paths,
    },
    ['id'],
  ),
  twin_update_checkpoint: dslObject(
    {
      threadId: dslIdentifier,
      nodeId: dslString(160, 1),
      action: dslChoice('advance', 'fail', 'rollback'),
      digest: goal,
      commitSha: dslOptional(dslString(64, 40, /^[0-9a-f]{40,64}$/)),
      reason: dslOptional(goal),
    },
    ['commitSha', 'reason'],
  ),
  meeting_convene: dslObject({
    title,
    kind: dslChoice(
      'architecture_review',
      'req_clarification',
      'pr_triage',
      'incident_postmortem',
      'release_go_nogo',
    ),
    threadId: dslIdentifier,
    participantBotIds: dslArray(dslIdentifier, 2, 5),
    agenda: goal,
  }),
  note_or_adr_write: dslObject({
    kind: dslChoice('adr', 'ai_spec', 'meeting_minutes'),
    threadId: dslIdentifier,
    title,
    markdown: dslString(32000, 1),
  }),
  whiteboard_sync_entity: dslObject(
    {
      boardId: dslOptional(dslIdentifier),
      threadId: dslIdentifier,
      entityType: dslChoice(
        'task',
        'checkpoint',
        'meeting',
        'note',
        'pr',
        'adr',
        'spec',
      ),
      entityId: dslString(180, 1),
      title,
      status: dslString(120, 1),
    },
    ['boardId'],
  ),
  verify_run_gates: dslObject(
    {
      threadId: dslIdentifier,
      gateSuite: dslChoice('fast', 'full', 'ui_probe', 'benchmark'),
      registerDiscovered: dslOptional(dslBoolean),
    },
    ['registerDiscovered'],
  ),
  memory_record: dslObject(
    {
      botId: dslIdentifier,
      threadId: dslOptional(dslIdentifier),
      checkpointId: dslOptional(dslString(160, 1)),
      kind: dslChoice(
        'rule',
        'decision',
        'checkpoint',
        'architecture',
        'incident',
      ),
      title,
      summary: goal,
      pinned: dslBoolean,
    },
    ['threadId', 'checkpointId'],
  ),
  worker_approval_review: dslObject({
    threadId: dslIdentifier,
    approvalId: dslIdentifier,
  }),
  worker_approval_answer: dslObject({
    threadId: dslIdentifier,
    approvalId: dslIdentifier,
    revision: dslInteger(1, 2),
    decision: dslChoice('approve', 'reject'),
    reason: dslString(1000, 1),
  }),
  human_escalate: dslObject({
    threadId: dslIdentifier,
    category: dslChoice(
      'approvals',
      'reviews',
      'ci_tests',
      'meetings',
      'escalations',
    ),
    severity,
    title,
    question: goal,
    options: dslArray(option, 2, 6),
    recommendedOptionId: dslIdentifier,
    reversibility: dslChoice('one_way', 'two_way'),
  }),
  spec_amend_runtime: dslObject(
    {
      workflowId: dslIdentifier,
      summary: title,
      modifiedReqIds: dslArray(
        dslString(64, 1, /^REQ-[A-Za-z0-9_-]+$/i),
        0,
        32,
      ),
      addedReqIds: dslOptional(
        dslArray(dslString(64, 1, /^REQ-[A-Za-z0-9_-]+$/i), 0, 32),
      ),
      removedReqIds: dslOptional(
        dslArray(dslString(64, 1, /^REQ-[A-Za-z0-9_-]+$/i), 0, 32),
      ),
      patches: dslArray(
        dslObject({
          relPath: dslString(256, 1),
          beforeExcerpt: dslExactString(16000, 1),
          afterExcerpt: dslExactString(16000, 0),
        }),
        1,
        24,
      ),
      approvedBy: dslOptional(
        dslObject({
          id: dslString(120, 1),
          name: dslString(120, 1),
          kind: dslChoice('agent'),
        }),
      ),
      triggerQuestionId: dslOptional(dslIdentifier),
    },
    ['addedReqIds', 'removedReqIds', 'approvedBy', 'triggerQuestionId'],
  ),
  spec_history_list: dslObject({
    workflowId: dslIdentifier,
  }),
  spec_amend_rollback: dslObject(
    {
      workflowId: dslIdentifier,
      targetAmendmentId: dslOptional(dslIdentifier),
      targetRevision: dslOptional(dslInteger(1, 100000)),
      targetSpecRefSha: dslOptional(dslString(64, 7, /^[0-9a-f]{7,64}$/i)),
      reason: dslOptional(dslString(500, 1)),
      approvedBy: dslOptional(
        dslObject({
          id: dslString(120, 1),
          name: dslString(120, 1),
          kind: dslChoice('agent'),
        }),
      ),
    },
    [
      'targetAmendmentId',
      'targetRevision',
      'targetSpecRefSha',
      'reason',
      'approvedBy',
    ],
  ),
} as const;

export type ChiefToolName = keyof typeof chiefToolSchemas;
export type ChiefToolInput<K extends ChiefToolName> = Validated<
  (typeof chiefToolSchemas)[K]
>;

export interface ChiefToolContext {
  readonly readOnlyReview?: {readonly evidenceId?: string};
  readonly batchInstructions?: string;
  readonly composerRun?: import('../../shared/v4-types.ts').ConversationRunOptions;
  readonly sourceSessionId: string;
  readonly sourcePostId: string;
  readonly channelId: string;
  readonly language: 'zh-CN' | 'en';
  readonly readOnly: boolean;
  readonly authorizedRepoIds: readonly string[];
  readonly callId?: string;
  readonly botId?: string;
  readonly signal?: AbortSignal;
  readonly authorizationCurrent?: () => boolean;
  readonly approvedResume?: string;
  readonly reviewedDraft?: {
    threadId: string;
    botId: string;
    workflowId: string;
    file: string;
    pausedEvent: number;
    round: number;
    snapshot: string;
    baseCommit: string;
    branch: string;
    worktreePath: string;
  };
  readonly testPilotReplay?: {
    threadId: string;
    blocked: string;
    workerId: string;
    tree: string;
  };
  readonly pinnedGateOnly?: boolean;
  readonly pinnedClaim?: {command: string; timeoutMs?: number};
  readonly onWorkerWait?: (operation: string, waiting: boolean) => void;
  readonly publishModelApproval?: (
    prompt: import('../../shared/native-provider-prompt.ts').NativeProviderPrompt,
  ) => void;
}
