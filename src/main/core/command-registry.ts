import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {
  AgentToolBundle,
  AgentToolSpec,
  ApprovalStatus,
  ApprovalReplyInput,
  CommandActor,
  CommandActorKind,
  CommandArgSchema,
  CommandAuditRecord,
  CommandBatchRequest,
  CommandBatchResult,
  CommandCatalogEntry,
  CommandDispatchRequest,
  CommandDispatchResult,
  CommandDomain,
  CommandRiskTier,
  InverseCommandRef,
  PendingApprovalRecord,
  TimelineProjection,
} from '../../shared/command-types.ts';
import {ForgeError} from '../../shared/errors.ts';
import {sha256Canonical} from './canonical-json.ts';

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function str(row: SqlRow, key: string, fallback = ''): string {
  const val = row[key];
  return typeof val === 'string' ? val : fallback;
}

function optRowStr(row: SqlRow, key: string): string | undefined {
  const val = row[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function optRowNum(row: SqlRow, key: string): number | undefined {
  const val = row[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function parseJsonObject(
  raw: string | undefined,
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON in historical rows.
  }
  return undefined;
}

export interface CommandExecutionContext {
  readonly sessionId: string;
  readonly actor: CommandActor;
  readonly threadId?: string;
  readonly targetLockKey: string;
  readonly currentRevision: number;
  readonly confirmed: boolean;
}

export interface CommandHandlerResult {
  readonly output: unknown;
  readonly newRevision?: number;
  readonly inverseCommand?: InverseCommandRef;
  readonly summary?: string;
}

export interface RegisteredCommand {
  readonly entry: CommandCatalogEntry;
  readonly resolveTargetLockKey: (
    sessionId: string,
    args: Readonly<Record<string, unknown>>,
  ) => string;
  readonly readRevision?: (
    sessionId: string,
    args: Readonly<Record<string, unknown>>,
  ) => number;
  readonly precheck?: (
    args: Readonly<Record<string, unknown>>,
    ctx: CommandExecutionContext,
  ) => void;
  readonly coordinatorMayAllow?: true;
  readonly formatApprovalSummary?: (
    args: Readonly<Record<string, unknown>>,
  ) => string;
  readonly execute: (
    args: Readonly<Record<string, unknown>>,
    ctx: CommandExecutionContext,
  ) => Promise<CommandHandlerResult> | CommandHandlerResult;
}

export interface CommandRegistryOptions {
  readonly db: DatabaseSync;
  readonly onPendingApprovalCreated?: (
    approval: PendingApprovalRecord,
  ) => string | undefined | Promise<string | undefined>;
  readonly onCommandExecuted?: (audit: CommandAuditRecord) => void;
  readonly onApprovalChanged?: (sessionId: string, commandId: string) => void;
}

function toJsonSchemaProps(schema: CommandArgSchema): {
  readonly properties: Record<string, Record<string, unknown>>;
  readonly required: string[];
} {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  for (const [key, prop] of Object.entries(schema)) {
    const entry: Record<string, unknown> = {
      type: prop.type,
      description: prop.description,
    };
    if (prop.enum) entry['enum'] = [...prop.enum];
    if (prop.minLength !== undefined) entry['minLength'] = prop.minLength;
    if (prop.maxLength !== undefined) entry['maxLength'] = prop.maxLength;
    if (prop.minimum !== undefined) entry['minimum'] = prop.minimum;
    if (prop.maximum !== undefined) entry['maximum'] = prop.maximum;
    properties[key] = entry;
    if (prop.required) {
      required.push(key);
    }
  }
  return {properties, required};
}

function toAgentToolSpec(entry: CommandCatalogEntry): AgentToolSpec {
  const {properties, required} = toJsonSchemaProps(entry.argSchema);
  return {
    name: entry.id,
    description: `[${entry.riskTier}] ${entry.summary}`,
    parameters: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
  };
}

const META_SEARCH_TOOL: AgentToolSpec = {
  name: 'command.search',
  description:
    'Search omitted long-tail platform commands on demand by keyword or domain.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          'Keyword(s) describing the desired UI, model, or workflow action.',
      },
      domain: {
        type: 'string',
        description:
          'Optional command domain filter (ui, feed, packet, decision, doc, model, etc.).',
      },
      limit: {
        type: 'number',
        description: 'Maximum matches to return (1..8).',
        minimum: 1,
        maximum: 8,
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
};

const META_DISPATCH_TOOL: AgentToolSpec = {
  name: 'command.dispatch',
  description:
    'Invoke any command discovered via command.search using its exact commandId and args schema.',
  parameters: {
    type: 'object',
    properties: {
      commandId: {
        type: 'string',
        description: 'Exact catalog command id returned by command.search.',
      },
      args: {
        type: 'object',
        description: 'Command arguments matching the catalog schema.',
      },
      expectedRevision: {
        type: 'number',
        description: 'Optional optimistic concurrency revision.',
      },
      idempotencyKey: {
        type: 'string',
        description: 'Optional idempotency key for safe retries.',
      },
    },
    required: ['commandId', 'args'],
    additionalProperties: false,
  },
};

function commandErrorCodeFromError(err: unknown): {
  readonly errorCode: string;
  readonly errorMessage: string;
} {
  if (err instanceof ForgeError) {
    const detailCode = err.details?.['commandErrorCode'];
    return {
      errorCode: typeof detailCode === 'string' ? detailCode : err.code,
      errorMessage: err.message,
    };
  }
  if (err instanceof Error) {
    return {errorCode: 'INTERNAL_ERROR', errorMessage: err.message};
  }
  return {errorCode: 'INTERNAL_ERROR', errorMessage: String(err)};
}

/**
 * Authoritative Unified Typed Command Registry with 3-tier Progressive
 * Disclosure, actor-scope enforcement, idempotency, optimistic concurrency,
 * universal R1 undo, TOCTOU-protected R2 inline approvals, and atomic batches.
 */
export class CommandRegistry {
  private readonly db: DatabaseSync;
  private readonly resolvingApprovals = new Set<string>();
  private readonly commands = new Map<string, RegisteredCommand>();
  private readonly onPendingApprovalCreated?: (
    approval: PendingApprovalRecord,
  ) => string | undefined | Promise<string | undefined>;
  private readonly onCommandExecuted?: (audit: CommandAuditRecord) => void;

  private readonly onApprovalChanged?: CommandRegistryOptions['onApprovalChanged'];

  constructor(options: CommandRegistryOptions) {
    this.db = options.db;
    this.onPendingApprovalCreated = options.onPendingApprovalCreated;
    this.onCommandExecuted = options.onCommandExecuted;
    this.onApprovalChanged = options.onApprovalChanged;
  }

  register(command: RegisteredCommand): void {
    const id = command.entry.id;
    if (this.commands.has(id)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Duplicate command registration: "${id}"`,
        400,
      );
    }
    if (
      command.entry.exposure === 'human_only' &&
      command.entry.actorScope !== 'human_only'
    ) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Command "${id}" has exposure "human_only" so actorScope must also be "human_only"`,
        400,
      );
    }
    this.commands.set(id, command);
  }

  getCommand(commandId: string): RegisteredCommand | undefined {
    return this.commands.get(commandId);
  }

  listCatalogEntries(options?: {
    readonly actorKind?: CommandActorKind;
    readonly domain?: CommandDomain;
  }): readonly CommandCatalogEntry[] {
    const entries: CommandCatalogEntry[] = [];
    for (const cmd of this.commands.values()) {
      const e = cmd.entry;
      if (
        options?.actorKind === 'agent' &&
        (e.actorScope === 'human_only' || e.exposure === 'human_only')
      ) {
        continue;
      }
      if (options?.domain && e.domain !== options.domain) {
        continue;
      }
      entries.push(e);
    }
    return entries.sort((a, b) => a.id.localeCompare(b.id));
  }

  /**
   * 3-Tier Progressive Disclosure builder:
   * Emits at most `maxHotTools` (default 8, hard cap 12) role-matched `hot`
   * tools plus the 2 meta-tools (`command.search` + `command.dispatch`).
   * Long-tail `catalog` commands and `human_only` commands consume 0 prompt tokens.
   */
  buildAgentToolBundle(
    role: string,
    options?: {readonly maxHotTools?: number},
  ): AgentToolBundle {
    const maxHotTools = Math.max(
      1,
      Math.min(12, Math.trunc(options?.maxHotTools ?? 8)),
    );
    const eligibleHot: CommandCatalogEntry[] = [];
    let totalCatalogCount = 0;

    for (const cmd of this.commands.values()) {
      const e = cmd.entry;
      if (e.actorScope !== 'human_and_agent' || e.exposure === 'human_only') {
        continue;
      }
      totalCatalogCount += 1;
      if (e.exposure !== 'hot') {
        continue;
      }
      if (e.roles && e.roles.length > 0 && !e.roles.includes(role)) {
        continue;
      }
      eligibleHot.push(e);
    }

    eligibleHot.sort((a, b) => a.id.localeCompare(b.id));
    const hotTools = eligibleHot.slice(0, maxHotTools).map(toAgentToolSpec);
    return {
      role,
      maxHotTools,
      hotTools,
      metaTools: [META_SEARCH_TOOL, META_DISPATCH_TOOL],
      totalCatalogCount,
      omittedCatalogCount: Math.max(0, totalCatalogCount - hotTools.length),
    };
  }

  /**
   * On-demand catalog search for `command.search` and human Command Palette.
   */
  searchCatalog(
    query: string,
    options?: {
      readonly actorKind?: CommandActorKind;
      readonly domain?: CommandDomain;
      readonly limit?: number;
    },
  ): readonly CommandCatalogEntry[] {
    const limit = Math.max(1, Math.min(8, Math.trunc(options?.limit ?? 5)));
    const pool = this.listCatalogEntries({
      actorKind: options?.actorKind,
      domain: options?.domain,
    });
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/[\s._-]+/)
      .filter(Boolean);

    if (tokens.length === 0) {
      return pool.slice(0, limit);
    }

    const scored: Array<{
      readonly entry: CommandCatalogEntry;
      readonly score: number;
    }> = [];
    for (const entry of pool) {
      const idLower = entry.id.toLowerCase();
      const summaryLower = entry.summary.toLowerCase();
      const keywordsLower = entry.keywords.map(k => k.toLowerCase());
      let score = 0;

      for (const tok of tokens) {
        if (idLower === tok) score += 20;
        else if (idLower.includes(tok)) score += 10;
        if (entry.domain.toLowerCase() === tok) score += 6;
        if (keywordsLower.some(k => k === tok)) score += 8;
        else if (keywordsLower.some(k => k.includes(tok))) score += 4;
        if (summaryLower.includes(tok)) score += 3;
      }

      if (score > 0) {
        scored.push({entry, score});
      }
    }

    scored.sort((a, b) =>
      b.score !== a.score
        ? b.score - a.score
        : a.entry.id.localeCompare(b.entry.id),
    );
    return scored.slice(0, limit).map(s => s.entry);
  }

  validateArgs(
    schema: CommandArgSchema,
    args: Readonly<Record<string, unknown>>,
  ): void {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Command args must be a JSON object',
        400,
      );
    }

    for (const key of Object.keys(args)) {
      if (!(key in schema)) {
        throw new ForgeError(
          'VALIDATION_ERROR',
          `Unknown argument "${key}" is not declared in command schema`,
          400,
        );
      }
    }

    for (const [key, prop] of Object.entries(schema)) {
      const val = args[key];
      if (val === undefined || val === null) {
        if (prop.required) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            `Missing required argument "${key}"`,
            400,
          );
        }
        continue;
      }

      switch (prop.type) {
        case 'string': {
          if (typeof val !== 'string') {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be a string`,
              400,
            );
          }
          if (prop.minLength !== undefined && val.length < prop.minLength) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" length must be >= ${prop.minLength}`,
              400,
            );
          }
          if (prop.maxLength !== undefined && val.length > prop.maxLength) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" length must be <= ${prop.maxLength}`,
              400,
            );
          }
          if (prop.enum && !prop.enum.includes(val)) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be one of: ${prop.enum.join(', ')}`,
              400,
            );
          }
          break;
        }
        case 'number': {
          if (typeof val !== 'number' || !Number.isFinite(val)) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be a finite number`,
              400,
            );
          }
          if (prop.minimum !== undefined && val < prop.minimum) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be >= ${prop.minimum}`,
              400,
            );
          }
          if (prop.maximum !== undefined && val > prop.maximum) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be <= ${prop.maximum}`,
              400,
            );
          }
          break;
        }
        case 'boolean': {
          if (typeof val !== 'boolean') {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be a boolean`,
              400,
            );
          }
          break;
        }
        case 'object': {
          if (typeof val !== 'object' || val === null || Array.isArray(val)) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be a JSON object`,
              400,
            );
          }
          break;
        }
        case 'array': {
          if (!Array.isArray(val)) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `Argument "${key}" must be an array`,
              400,
            );
          }
          break;
        }
      }
    }
  }

  private persistAuditRow(record: CommandAuditRecord): void {
    this.db
      .prepare(
        `INSERT INTO v4_command_audit
         (execution_id, session_id, command_id, domain, actor_id, actor_kind, thread_id,
          risk_tier, status, idempotency_key, target_lock_key, expected_revision,
          result_revision, input_hash, input_json, output_json, inverse_json,
          error_code, error_message, undone_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.executionId,
        record.sessionId,
        record.commandId,
        record.domain,
        record.actorId,
        record.actorKind,
        record.threadId ?? null,
        record.riskTier,
        record.status,
        record.idempotencyKey ?? null,
        record.targetLockKey,
        record.expectedRevision ?? null,
        record.resultRevision ?? null,
        record.inputHash,
        JSON.stringify(record.args),
        record.output !== undefined ? JSON.stringify(record.output) : null,
        record.inverseCommand ? JSON.stringify(record.inverseCommand) : null,
        record.errorCode ?? null,
        record.errorMessage ?? null,
        record.undoneAt ?? null,
        record.createdAt,
      );
    this.onCommandExecuted?.(record);
  }

  private mapAuditRow(row: SqlRow): CommandAuditRecord {
    const parsedOutput = optRowStr(row, 'output_json');
    const parsedInverse = parseJsonObject(optRowStr(row, 'inverse_json'));
    const inverseCommand: InverseCommandRef | undefined =
      parsedInverse && typeof parsedInverse['commandId'] === 'string'
        ? {
            commandId: parsedInverse['commandId'],
            args:
              parsedInverse['args'] &&
              typeof parsedInverse['args'] === 'object' &&
              !Array.isArray(parsedInverse['args'])
                ? (parsedInverse['args'] as Record<string, unknown>)
                : {},
            ...(typeof parsedInverse['targetLockKey'] === 'string'
              ? {targetLockKey: parsedInverse['targetLockKey']}
              : {}),
          }
        : undefined;

    return {
      executionId: str(row, 'execution_id'),
      sessionId: str(row, 'session_id'),
      commandId: str(row, 'command_id'),
      domain: str(row, 'domain') as CommandDomain,
      actorId: str(row, 'actor_id'),
      actorKind: str(row, 'actor_kind') as CommandActorKind,
      threadId: optRowStr(row, 'thread_id'),
      riskTier: str(row, 'risk_tier') as CommandRiskTier,
      status: str(row, 'status') as CommandAuditRecord['status'],
      idempotencyKey: optRowStr(row, 'idempotency_key'),
      targetLockKey: str(row, 'target_lock_key'),
      expectedRevision: optRowNum(row, 'expected_revision'),
      resultRevision: optRowNum(row, 'result_revision'),
      inputHash: str(row, 'input_hash'),
      args: parseJsonObject(str(row, 'input_json', '{}')) ?? {},
      output: parsedOutput ? (JSON.parse(parsedOutput) as unknown) : undefined,
      inverseCommand,
      errorCode: optRowStr(row, 'error_code'),
      errorMessage: optRowStr(row, 'error_message'),
      undoneAt: optRowStr(row, 'undone_at'),
      createdAt: str(row, 'created_at'),
    };
  }

  private mapApprovalRow(row: SqlRow): PendingApprovalRecord {
    const parsedArgs = parseJsonObject(str(row, 'input_json', '{}')) ?? {};
    return {
      approvalId: str(row, 'approval_id'),
      revision: row.status === 'pending' ? 1 : 2,
      answeredBy:
        row.response_kind === 'person' ||
        row.response_kind === 'coordinator' ||
        row.response_kind === 'auto' ||
        row.response_kind === 'worker-ended'
          ? row.response_kind
          : undefined,
      sourcePostId: optRowStr(row, 'source_post_id'),
      expiresAt:
        row.status === 'pending' ? optRowStr(row, 'expires_at') : undefined,
      coordinatorMayAllow: Boolean(
        row.worker_scope === 1 &&
        this.commands.get(str(row, 'command_id'))?.coordinatorMayAllow &&
        parsedArgs.coordinatorMayAllow !== false &&
        parsedArgs.redactionCrossedNewline !== true &&
        this.approvalWorker(
          str(row, 'session_id'),
          optRowStr(row, 'thread_id'),
          str(row, 'actor_id'),
        ),
      ),
      sessionId: str(row, 'session_id'),
      commandId: str(row, 'command_id'),
      actorId: str(row, 'actor_id'),
      threadId: optRowStr(row, 'thread_id'),
      postId: optRowStr(row, 'post_id'),
      targetLockKey: str(row, 'target_lock_key'),
      expectedRevision: optRowNum(row, 'expected_revision') ?? 0,
      payloadHash: str(row, 'payload_hash'),
      args: parsedArgs,
      summary: str(row, 'summary'),
      riskTier: str(row, 'risk_tier') as CommandRiskTier,
      status: str(row, 'status') as ApprovalStatus,
      decidedBy: optRowStr(row, 'decided_by'),
      decisionNote: optRowStr(row, 'decision_note'),
      executedExecutionId: optRowStr(row, 'executed_execution_id'),
      createdAt: str(row, 'created_at'),
      decidedAt: optRowStr(row, 'decided_at'),
    };
  }

  private buildRejection(input: {
    readonly executionId: string;
    readonly req: CommandDispatchRequest;
    readonly domain: CommandDomain;
    readonly riskTier: CommandRiskTier;
    readonly targetLockKey: string;
    readonly inputHash: string;
    readonly errorCode: string;
    readonly errorMessage: string;
  }): CommandDispatchResult {
    this.persistAuditRow({
      executionId: input.executionId,
      sessionId: input.req.sessionId,
      commandId: input.req.commandId,
      domain: input.domain,
      actorId: input.req.actor.id,
      actorKind: input.req.actor.kind,
      threadId: input.req.threadId,
      riskTier: input.riskTier,
      status: 'rejected',
      idempotencyKey: undefined,
      targetLockKey: input.targetLockKey,
      expectedRevision: input.req.expectedRevision,
      inputHash: input.inputHash,
      args: input.req.args,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
      createdAt: nowIso(),
    });
    return {
      status: 'rejected',
      executionId: input.executionId,
      commandId: input.req.commandId,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
    };
  }

  private needsInlineApproval(
    cmd: RegisteredCommand,
    actor: CommandActor,
    confirmed: boolean,
  ): boolean {
    if (confirmed) return false;
    const tier = cmd.entry.riskTier;
    if (tier === 'R2_MILESTONE_CONFIRM') {
      return actor.kind === 'agent';
    }
    if (tier === 'R3_EXTERNAL_OR_DESTRUCTIVE') {
      return true;
    }
    return false;
  }

  async dispatch(
    req: CommandDispatchRequest,
    options?: {
      readonly workerDispatchId?: string;
      readonly requireApproval?: boolean;
      readonly untrustedTransport?: boolean;
    },
  ): Promise<CommandDispatchResult> {
    if (
      req.idempotencyKey?.startsWith('approval:') &&
      !(
        req.confirmed &&
        this.resolvingApprovals.has(
          req.idempotencyKey.slice('approval:'.length),
        )
      )
    )
      throw new ForgeError(
        'VALIDATION_ERROR',
        'This idempotency key is reserved for approval receipts.',
        400,
      );
    if (
      req.sourcePostId &&
      !this.db
        .prepare('SELECT 1 FROM v4_collab_posts WHERE session_id=? AND id=?')
        .get(req.sessionId, req.sourcePostId)
    )
      throw new ForgeError(
        'NOT_FOUND',
        'Approval source post is not in this session.',
        404,
      );
    const executionId = `exec-${randomUUID().slice(0, 12)}`;
    const inputHash = sha256Canonical({
      commandId: req.commandId,
      args: req.args ?? {},
    });
    const cmd = this.commands.get(req.commandId);
    if (!cmd) {
      const domain = (req.commandId.split('.')[0] || 'system') as CommandDomain;
      return this.buildRejection({
        executionId,
        req,
        domain,
        riskTier: 'R0_VIEW_OR_READ',
        targetLockKey: `unknown:${req.commandId}`,
        inputHash,
        errorCode: 'UNKNOWN_COMMAND',
        errorMessage: `Unknown command "${req.commandId}"`,
      });
    }

    const {entry} = cmd;

    if (entry.actorScope === 'human_only' && req.actor.kind !== 'human') {
      return this.buildRejection({
        executionId,
        req,
        domain: entry.domain,
        riskTier: entry.riskTier,
        targetLockKey: `policy:${entry.id}`,
        inputHash,
        errorCode: 'FORBIDDEN_ACTOR_SCOPE',
        errorMessage: `Command "${entry.id}" is restricted to human actors`,
      });
    }
    if (entry.actorScope === 'system_internal' && req.actor.kind !== 'system') {
      return this.buildRejection({
        executionId,
        req,
        domain: entry.domain,
        riskTier: entry.riskTier,
        targetLockKey: `system:${entry.id}`,
        inputHash,
        errorCode: 'FORBIDDEN_ACTOR_SCOPE',
        errorMessage: `Command "${entry.id}" is restricted to system internal callers`,
      });
    }

    try {
      this.validateArgs(entry.argSchema, req.args);
    } catch (err) {
      const {errorCode, errorMessage} = commandErrorCodeFromError(err);
      return this.buildRejection({
        executionId,
        req,
        domain: entry.domain,
        riskTier: entry.riskTier,
        targetLockKey: `invalid:${entry.id}`,
        inputHash,
        errorCode,
        errorMessage,
      });
    }

    const targetLockKey = cmd.resolveTargetLockKey(req.sessionId, req.args);

    if (req.idempotencyKey) {
      const existingRow = this.db
        .prepare(
          `SELECT * FROM v4_command_audit
           WHERE session_id = ? AND idempotency_key = ? AND status = 'executed'
           LIMIT 1`,
        )
        .get(req.sessionId, req.idempotencyKey) as SqlRow | undefined;
      if (existingRow) {
        const existing = this.mapAuditRow(existingRow);
        if (existing.inputHash !== inputHash) {
          return this.buildRejection({
            executionId,
            req,
            domain: entry.domain,
            riskTier: entry.riskTier,
            targetLockKey,
            inputHash,
            errorCode: 'IDEMPOTENCY_CONFLICT',
            errorMessage: `Idempotency key "${req.idempotencyKey}" already executed with different arguments`,
          });
        }
        return {
          status: 'replayed',
          executionId: existing.executionId,
          commandId: existing.commandId,
          targetLockKey: existing.targetLockKey,
          resultRevision: existing.resultRevision ?? 0,
          output: existing.output,
          undoable: Boolean(existing.inverseCommand) && !existing.undoneAt,
        };
      }
    }

    if (req.idempotencyKey) {
      const requested = this.db
        .prepare(
          'SELECT * FROM v4_command_approvals WHERE session_id=? AND request_key=?',
        )
        .get(req.sessionId, req.idempotencyKey) as SqlRow | undefined;
      if (requested) {
        const approval = this.mapApprovalRow(requested);
        if (
          approval.commandId !== req.commandId ||
          approval.actorId !== req.actor.id ||
          approval.threadId !== req.threadId ||
          approval.sourcePostId !== req.sourcePostId ||
          sha256Canonical(approval.args) !== sha256Canonical(req.args)
        )
          throw new ForgeError(
            'IDEMPOTENCY_CONFLICT',
            'This request key belongs to another approval.',
            409,
          );
        return {
          status: 'pending_approval',
          executionId: approval.approvalId,
          commandId: req.commandId,
          approval,
        };
      }
    }
    const currentRevision = cmd.readRevision
      ? cmd.readRevision(req.sessionId, req.args)
      : 0;
    if (
      req.expectedRevision !== undefined &&
      req.expectedRevision !== currentRevision
    ) {
      return this.buildRejection({
        executionId,
        req,
        domain: entry.domain,
        riskTier: entry.riskTier,
        targetLockKey,
        inputHash,
        errorCode: 'CONFLICT_STALE_REVISION',
        errorMessage: `Expected revision ${req.expectedRevision} for ${targetLockKey}, current revision is ${currentRevision}`,
      });
    }

    const ctx: CommandExecutionContext = {
      sessionId: req.sessionId,
      actor: req.actor,
      threadId: req.threadId,
      targetLockKey,
      currentRevision,
      confirmed: Boolean(req.confirmed),
    };

    if (cmd.precheck) {
      try {
        cmd.precheck(req.args, ctx);
      } catch (err) {
        const {errorCode, errorMessage} = commandErrorCodeFromError(err);
        return this.buildRejection({
          executionId,
          req,
          domain: entry.domain,
          riskTier: entry.riskTier,
          targetLockKey,
          inputHash,
          errorCode,
          errorMessage,
        });
      }
    }

    const gatedWrite =
      entry.riskTier === 'R2_MILESTONE_CONFIRM' ||
      entry.riskTier === 'R3_EXTERNAL_OR_DESTRUCTIVE';
    if (
      (options?.requireApproval && gatedWrite) ||
      this.needsInlineApproval(cmd, req.actor, Boolean(req.confirmed))
    ) {
      const worker =
        (!options?.untrustedTransport || Boolean(options.workerDispatchId)) &&
        this.approvalWorker(req.sessionId, req.threadId, req.actor.id);
      const approvalId = `appr-${randomUUID().slice(0, 10)}`;
      const payloadHash = sha256Canonical({
        commandId: entry.id,
        args: req.args,
        expectedRevision: currentRevision,
      });
      const summary = cmd.formatApprovalSummary
        ? cmd.formatApprovalSummary(req.args)
        : `${entry.summary} (${entry.id})`;
      const createdAt = nowIso();
      let approval: PendingApprovalRecord = {
        approvalId,
        revision: 1,
        sourcePostId: req.sourcePostId,
        coordinatorMayAllow: Boolean(worker && cmd.coordinatorMayAllow),
        expiresAt: undefined,
        sessionId: req.sessionId,
        commandId: entry.id,
        actorId: req.actor.id,
        threadId: req.threadId,
        targetLockKey,
        expectedRevision: currentRevision,
        payloadHash,
        args: req.args,
        summary,
        riskTier: entry.riskTier,
        status: 'pending',
        createdAt,
      };

      this.db
        .prepare(
          `INSERT INTO v4_command_approvals
           (approval_id, session_id, command_id, actor_id, thread_id, post_id,
            target_lock_key, expected_revision, payload_hash, input_json, summary,
            risk_tier, status, created_at, source_post_id, request_key, expires_at, worker_scope, worker_dispatch_id)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          approval.approvalId,
          approval.sessionId,
          approval.commandId,
          approval.actorId,
          approval.threadId ?? null,
          approval.targetLockKey,
          approval.expectedRevision,
          approval.payloadHash,
          JSON.stringify(approval.args),
          approval.summary,
          approval.riskTier,
          approval.createdAt,
          approval.sourcePostId ?? null,
          req.idempotencyKey ?? null,
          approval.expiresAt ?? null,
          worker ? 1 : 0,
          options?.workerDispatchId ?? null,
        );

      if (this.onPendingApprovalCreated) {
        const postId = await this.onPendingApprovalCreated(approval);
        if (postId) {
          this.db
            .prepare(
              'UPDATE v4_command_approvals SET post_id = ? WHERE approval_id = ?',
            )
            .run(postId, approval.approvalId);
          approval = {...approval, postId};
        }
      }

      this.persistAuditRow({
        executionId,
        sessionId: req.sessionId,
        commandId: entry.id,
        domain: entry.domain,
        actorId: req.actor.id,
        actorKind: req.actor.kind,
        threadId: req.threadId,
        riskTier: entry.riskTier,
        status: 'pending_approval',
        targetLockKey,
        expectedRevision: currentRevision,
        inputHash,
        args: req.args,
        output: {approvalId: approval.approvalId, postId: approval.postId},
        createdAt,
      });

      this.onApprovalChanged?.(approval.sessionId, approval.commandId);
      return {
        status: 'pending_approval',
        executionId,
        commandId: entry.id,
        approval,
      };
    }

    try {
      const handlerResult = await cmd.execute(req.args, ctx);
      const resultRevision =
        handlerResult.newRevision ??
        (cmd.readRevision
          ? cmd.readRevision(req.sessionId, req.args)
          : currentRevision);
      const undoable = Boolean(handlerResult.inverseCommand);
      const projection: TimelineProjection =
        entry.riskTier === 'R1_REVERSIBLE_MUTATION' && undoable
          ? 'receipt_with_undo'
          : entry.timelineProjection;

      this.persistAuditRow({
        executionId,
        sessionId: req.sessionId,
        commandId: entry.id,
        domain: entry.domain,
        actorId: req.actor.id,
        actorKind: req.actor.kind,
        threadId: req.threadId,
        riskTier: entry.riskTier,
        status: 'executed',
        idempotencyKey: req.idempotencyKey,
        targetLockKey,
        expectedRevision: currentRevision,
        resultRevision,
        inputHash,
        args: req.args,
        output: handlerResult.output,
        inverseCommand: handlerResult.inverseCommand,
        createdAt: nowIso(),
      });

      return {
        status: 'executed',
        executionId,
        commandId: entry.id,
        targetLockKey,
        resultRevision,
        output: handlerResult.output,
        undoable,
        timelineProjection: projection,
      };
    } catch (err) {
      const {errorCode, errorMessage} = commandErrorCodeFromError(err);
      return this.buildRejection({
        executionId,
        req,
        domain: entry.domain,
        riskTier: entry.riskTier,
        targetLockKey,
        inputHash,
        errorCode,
        errorMessage,
      });
    }
  }

  async resolveApproval(
    input: ApprovalReplyInput & {
      readonly actor: CommandActor;
    },
    coordinatorThreadId?: string,
  ): Promise<{
    readonly approval: PendingApprovalRecord;
    readonly execution?: CommandDispatchResult;
  }> {
    if (
      input.actor.kind !== 'human' &&
      !(input.actor.kind === 'agent' && coordinatorThreadId)
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'Only a human actor may approve or reject command approvals',
        403,
        {commandErrorCode: 'FORBIDDEN_ACTOR_SCOPE'},
      );
    }

    const row = this.db
      .prepare(
        `SELECT * FROM v4_command_approvals
         WHERE session_id = ? AND approval_id = ? LIMIT 1`,
      )
      .get(input.sessionId, input.approvalId) as SqlRow | undefined;
    if (!row) {
      throw new ForgeError(
        'NOT_FOUND',
        `Approval "${input.approvalId}" not found`,
        404,
      );
    }

    this.settleWorkerApprovals();
    const approval = this.getApproval(input.sessionId, input.approvalId)!;
    const answeredBy = coordinatorThreadId ? 'coordinator' : 'person';
    const note = input.note?.trim();
    const matchingAnswer =
      approval.status ===
        (input.action === 'approve' ? 'approved' : 'rejected') &&
      approval.decidedBy === input.actor.id &&
      approval.decisionNote === note &&
      input.expectedApprovalRevision === 1;
    if (matchingAnswer && approval.answeredBy === answeredBy) return {approval};
    if (
      coordinatorThreadId &&
      (row.worker_scope !== 1 ||
        approval.threadId !== coordinatorThreadId ||
        !this.approvalWorker(
          approval.sessionId,
          approval.threadId,
          approval.actorId,
        ) ||
        approval.actorId === input.actor.id ||
        !note ||
        !(approval.riskTier === 'R2_MILESTONE_CONFIRM') ||
        (input.action === 'approve' &&
          !(
            approval.coordinatorMayAllow &&
            approval.args.coordinatorMayAllow !== false &&
            approval.args.redactionCrossedNewline !== true &&
            this.coordinatorApprovalsEnabled()
          )))
    ) {
      throw new ForgeError(
        'POLICY_DENIED',
        'This worker approval requires a person or an authorized coordinator with a reason.',
        403,
      );
    }
    if (
      input.expectedApprovalRevision !== undefined &&
      approval.revision !== input.expectedApprovalRevision
    )
      throw new ForgeError('CONFLICT', 'This approval has moved on.', 409, {
        currentRevision: approval.revision,
        status: approval.status,
      });
    if (approval.status !== 'pending') {
      throw new ForgeError(
        'CONFLICT',
        `Approval "${input.approvalId}" is already ${approval.status}`,
        409,
        {commandErrorCode: 'CONFLICT_STALE_APPROVAL'},
      );
    }

    if (this.resolvingApprovals.has(approval.approvalId)) {
      throw new ForgeError(
        'CONFLICT',
        'This approval already has an answer in progress.',
        409,
        {commandErrorCode: 'CONFLICT_STALE_APPROVAL'},
      );
    }
    this.resolvingApprovals.add(approval.approvalId);
    try {
      const now = nowIso();
      if (input.action === 'reject') {
        this.db
          .prepare(
            `UPDATE v4_command_approvals
           SET status = 'rejected', decided_by = ?, decision_note = ?, decided_at = ?, response_kind = ?
           WHERE approval_id = ?`,
          )
          .run(
            input.actor.id,
            note ?? null,
            now,
            answeredBy,
            approval.approvalId,
          );
        this.onApprovalChanged?.(approval.sessionId, approval.commandId);
        return {
          approval: {
            ...approval,
            status: 'rejected',
            revision: 2,
            answeredBy,
            expiresAt: undefined,
            decidedBy: input.actor.id,
            decisionNote: note,
            decidedAt: now,
          },
        };
      }

      const cmd = this.commands.get(approval.commandId);
      if (!cmd) {
        throw new ForgeError(
          'NOT_FOUND',
          `Command "${approval.commandId}" is no longer registered`,
          404,
        );
      }

      const receipt = this.db
        .prepare(
          "SELECT * FROM v4_command_audit WHERE session_id=? AND idempotency_key=? AND status='executed'",
        )
        .get(approval.sessionId, `approval:${approval.approvalId}`);
      const recomputedHash = sha256Canonical({
        commandId: approval.commandId,
        args: approval.args,
        expectedRevision: approval.expectedRevision,
      });
      const currentRevision = cmd.readRevision
        ? cmd.readRevision(approval.sessionId, approval.args)
        : 0;
      if (
        recomputedHash !== approval.payloadHash ||
        (!receipt && currentRevision !== approval.expectedRevision)
      ) {
        this.db
          .prepare(
            `UPDATE v4_command_approvals
           SET status = 'stale', decided_by = ?, decision_note = ?, decided_at = ?, response_kind = ?
           WHERE approval_id = ?`,
          )
          .run(
            input.actor.id,
            `State drifted from rev ${approval.expectedRevision} to rev ${currentRevision}`,
            now,
            answeredBy,
            approval.approvalId,
          );
        this.onApprovalChanged?.(approval.sessionId, approval.commandId);
        throw new ForgeError(
          'CONFLICT',
          `Approval "${approval.approvalId}" is stale: state changed from rev ${approval.expectedRevision} to rev ${currentRevision}`,
          409,
          {commandErrorCode: 'CONFLICT_STALE_APPROVAL'},
        );
      }

      const audit = receipt ? this.mapAuditRow(receipt) : undefined;
      const execution = audit
        ? {
            status: 'replayed' as const,
            executionId: audit.executionId,
            commandId: audit.commandId,
            targetLockKey: audit.targetLockKey,
            resultRevision: audit.resultRevision ?? 0,
            output: audit.output,
            undoable: Boolean(audit.inverseCommand) && !audit.undoneAt,
          }
        : await this.dispatch({
            sessionId: approval.sessionId,
            commandId: approval.commandId,
            args: approval.args,
            actor: input.actor,
            threadId: approval.threadId,
            expectedRevision: approval.expectedRevision,
            idempotencyKey: `approval:${approval.approvalId}`,
            confirmed: true,
          });

      if (execution.status === 'rejected') {
        throw new ForgeError('CONFLICT', execution.errorMessage, 409, {
          commandErrorCode: execution.errorCode,
        });
      }

      this.db
        .prepare(
          `UPDATE v4_command_approvals
         SET status = 'approved', decided_by = ?, decision_note = ?, executed_execution_id = ?, decided_at = ?, response_kind = ?
         WHERE approval_id = ?`,
        )
        .run(
          input.actor.id,
          note ?? null,
          execution.executionId,
          now,
          answeredBy,
          approval.approvalId,
        );

      this.onApprovalChanged?.(approval.sessionId, approval.commandId);
      return {
        approval: {
          ...approval,
          status: 'approved',
          revision: 2,
          answeredBy,
          expiresAt: undefined,
          decidedBy: input.actor.id,
          decisionNote: note,
          executedExecutionId: execution.executionId,
          decidedAt: now,
        },
        execution,
      };
    } finally {
      this.resolvingApprovals.delete(approval.approvalId);
    }
  }

  async undo(input: {
    readonly sessionId: string;
    readonly executionId: string;
    readonly actor: CommandActor;
  }): Promise<CommandDispatchResult> {
    const row = this.db
      .prepare(
        `SELECT * FROM v4_command_audit
         WHERE session_id = ? AND execution_id = ? LIMIT 1`,
      )
      .get(input.sessionId, input.executionId) as SqlRow | undefined;
    if (!row) {
      throw new ForgeError(
        'NOT_FOUND',
        `Execution "${input.executionId}" not found`,
        404,
      );
    }
    const audit = this.mapAuditRow(row);
    if (audit.status !== 'executed') {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Execution "${input.executionId}" has status "${audit.status}" and cannot be undone`,
        400,
      );
    }
    if (audit.undoneAt) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Execution "${input.executionId}" has already been undone`,
        400,
      );
    }
    if (!audit.inverseCommand) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        `Command "${audit.commandId}" does not define an inverse undo command`,
        400,
      );
    }

    const res = await this.dispatch({
      sessionId: input.sessionId,
      commandId: audit.inverseCommand.commandId,
      args: audit.inverseCommand.args,
      actor: input.actor,
      threadId: audit.threadId,
      confirmed: false,
    });

    if (res.status === 'executed' || res.status === 'replayed') {
      this.db
        .prepare(
          'UPDATE v4_command_audit SET undone_at = ? WHERE execution_id = ?',
        )
        .run(nowIso(), audit.executionId);
    }
    return res;
  }

  /**
   * Two-phase atomic batch dispatcher:
   * 1. Dry-run validates every item (existence, actorScope, schema, expectedRevision,
   *    non-gated risk tier for agents, and domain precheck) BEFORE mutating anything.
   * 2. Executes sequentially; on any mid-batch failure, rolls back prior undoable steps
   *    in reverse order.
   */
  async dispatchBatch(req: CommandBatchRequest): Promise<CommandBatchResult> {
    if (req.commands.length === 0) {
      return {status: 'executed', results: [], rolledBackCount: 0};
    }

    // Track simulated revisions per lock key within the batch for chained calls.
    const seenLockExpected = new Map<string, number>();

    for (const item of req.commands) {
      const cmd = this.commands.get(item.commandId);
      if (!cmd) {
        return {
          status: 'rejected',
          results: [],
          rolledBackCount: 0,
          errorCode: 'UNKNOWN_COMMAND',
          errorMessage: `Unknown command "${item.commandId}" in batch dry-run`,
        };
      }
      if (
        (cmd.entry.actorScope === 'human_only' && req.actor.kind !== 'human') ||
        (cmd.entry.actorScope === 'system_internal' &&
          req.actor.kind !== 'system')
      ) {
        return {
          status: 'rejected',
          results: [],
          rolledBackCount: 0,
          errorCode: 'FORBIDDEN_ACTOR_SCOPE',
          errorMessage: `Actor "${req.actor.kind}" cannot run "${item.commandId}" in batch`,
        };
      }
      if (this.needsInlineApproval(cmd, req.actor, false)) {
        return {
          status: 'rejected',
          results: [],
          rolledBackCount: 0,
          errorCode: 'VALIDATION_ERROR',
          errorMessage: `Command "${item.commandId}" requires inline approval and cannot run inside an unconfirmed batch`,
        };
      }
      try {
        this.validateArgs(cmd.entry.argSchema, item.args);
        const lockKey = cmd.resolveTargetLockKey(req.sessionId, item.args);
        const currentRev = cmd.readRevision
          ? cmd.readRevision(req.sessionId, item.args)
          : 0;
        const firstCheckedRev = seenLockExpected.get(lockKey);
        if (
          item.expectedRevision !== undefined &&
          firstCheckedRev === undefined &&
          item.expectedRevision !== currentRev
        ) {
          return {
            status: 'rejected',
            results: [],
            rolledBackCount: 0,
            errorCode: 'CONFLICT_STALE_REVISION',
            errorMessage: `Expected revision ${item.expectedRevision} for ${lockKey}, current is ${currentRev}`,
          };
        }
        seenLockExpected.set(lockKey, currentRev);
        if (cmd.precheck) {
          cmd.precheck(item.args, {
            sessionId: req.sessionId,
            actor: req.actor,
            threadId: req.threadId,
            targetLockKey: lockKey,
            currentRevision: currentRev,
            confirmed: false,
          });
        }
      } catch (err) {
        const {errorCode, errorMessage} = commandErrorCodeFromError(err);
        return {
          status: 'rejected',
          results: [],
          rolledBackCount: 0,
          errorCode,
          errorMessage,
        };
      }
    }

    const results: CommandDispatchResult[] = [];
    const undoableExecIds: string[] = [];

    for (const item of req.commands) {
      const res = await this.dispatch({
        sessionId: req.sessionId,
        commandId: item.commandId,
        args: item.args,
        actor: req.actor,
        threadId: req.threadId,
        expectedRevision: item.expectedRevision,
        idempotencyKey: item.idempotencyKey,
      });
      results.push(res);

      if (res.status === 'rejected') {
        let rolledBackCount = 0;
        for (let i = undoableExecIds.length - 1; i >= 0; i -= 1) {
          const execId = undoableExecIds[i]!;
          try {
            const undoRes = await this.undo({
              sessionId: req.sessionId,
              executionId: execId,
              actor: {
                id: 'system-batch-rollback',
                kind: req.actor.kind,
                name: 'Batch Rollback',
              },
            });
            if (undoRes.status === 'executed') {
              rolledBackCount += 1;
            }
          } catch {
            // Best-effort rollback of remaining prior steps.
          }
        }
        return {
          status: 'rolled_back',
          results,
          rolledBackCount,
          errorCode: res.errorCode,
          errorMessage: res.errorMessage,
        };
      }

      if (res.status === 'executed' && res.undoable) {
        undoableExecIds.push(res.executionId);
      }
    }

    return {
      status: 'executed',
      results,
      rolledBackCount: 0,
    };
  }

  private approvalWorker(
    sessionId: string,
    threadId: string | undefined,
    actorId: string,
  ): boolean {
    if (!threadId) return false;
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM chief_threads
      WHERE id=? AND session_id=? AND bot_id=? AND status IN ('running','awaiting_human')`,
        )
        .get(threadId, sessionId, actorId),
    );
  }

  getApproval(
    sessionId: string,
    approvalId: string,
  ): PendingApprovalRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM v4_command_approvals WHERE session_id=? AND approval_id=?',
      )
      .get(sessionId, approvalId) as SqlRow | undefined;
    return row ? this.mapApprovalRow(row) : null;
  }

  coordinatorApprovalsEnabled(): boolean {
    return (
      this.db
        .prepare(
          "SELECT value_json FROM v4_settings_kv WHERE key='coordinator_approvals_enabled'",
        )
        .get()?.value_json === 'true'
    );
  }

  setCoordinatorApprovals(enabled: boolean): void {
    this.db
      .prepare(
        `INSERT INTO v4_settings_kv(key,value_json,updated_at) VALUES('coordinator_approvals_enabled',?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`,
      )
      .run(JSON.stringify(enabled), nowIso());
  }

  settleWorkerApprovals(now = nowIso()): void {
    const due = this.db
      .prepare(
        `SELECT a.approval_id,
      CASE WHEN a.expires_at <= ? THEN 'expired' ELSE 'stale' END AS next_status
      FROM v4_command_approvals a
      WHERE a.status='pending' AND a.worker_scope=1 AND (
        a.expires_at <= ? OR NOT EXISTS (
          SELECT 1 FROM chief_threads t WHERE t.id=a.thread_id AND t.session_id=a.session_id
            AND t.bot_id=a.actor_id AND t.status IN ('running','awaiting_human')
            AND (a.worker_dispatch_id IS NULL OR (t.dispatch_id=a.worker_dispatch_id AND EXISTS (
              SELECT 1 FROM orch_dispatches d WHERE d.id=a.worker_dispatch_id AND d.status='dispatched' AND d.capability_revoked_at IS NULL
            )))
        ))`,
      )
      .all(now, now);
    const settle = this.db
      .prepare(`UPDATE v4_command_approvals SET status=?, response_kind=?, decided_at=?
      WHERE approval_id=? AND status='pending' RETURNING session_id,command_id`);
    for (const item of due) {
      const id = String(item.approval_id);
      if (this.resolvingApprovals.has(id)) continue;
      const result = settle.get(
        item.next_status as string,
        item.next_status === 'expired' ? 'auto' : 'worker-ended',
        now,
        id,
      );
      if (result)
        this.onApprovalChanged?.(
          String(result.session_id),
          String(result.command_id),
        );
    }
  }

  listApprovals(
    sessionId: string,
    status?: ApprovalStatus,
  ): readonly PendingApprovalRecord[] {
    this.settleWorkerApprovals();
    const rows = status
      ? (this.db
          .prepare(
            `SELECT * FROM v4_command_approvals
             WHERE session_id = ? AND status = ?
             ORDER BY created_at DESC`,
          )
          .all(sessionId, status) as SqlRow[])
      : (this.db
          .prepare(
            `SELECT * FROM v4_command_approvals
             WHERE session_id = ?
             ORDER BY created_at DESC`,
          )
          .all(sessionId) as SqlRow[]);
    return rows.map(r => this.mapApprovalRow(r));
  }

  listAudit(sessionId: string, limit = 50): readonly CommandAuditRecord[] {
    const clamped = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM v4_command_audit
         WHERE session_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(sessionId, clamped) as SqlRow[];
    return rows.map(r => this.mapAuditRow(r));
  }
}
