import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {
  assertLegalStageTransition,
  classifyChangeTier,
  CommandRegistry,
  nextStageForTier,
} from '../core/index.ts';
import type {
  ChangeOriginMode,
  ChangePacketRecord,
  ChangeStage,
  ChangeTier,
  DecisionLedgerItem,
  DecisionOption,
  DecisionReversibility,
  DecisionStatus,
  PendingApprovalRecord,
} from '../../shared/command-types.ts';
import {ForgeError} from '../../shared/errors.ts';
import type {
  AgentBindingKind,
  KernelId,
  V4SseEvent,
} from '../../shared/v4-types.ts';
import type {ForgeStore} from '../persistence/database.ts';
import type {ModelGatewayEngine} from '../providers/model-gateway.ts';
import type {RequirementsCollabEngine} from '../spec-workflow/requirements-collab.ts';
import {
  EscalationBridgeService,
  WORKER_PERMISSION_ESCALATION_COMMAND_ID,
  type EscalationBridgeServiceOptions,
  type EscalationResolutionResumeEvent,
} from './escalation-bridge-service.ts';

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function str(row: SqlRow, key: string, fallback = ''): string {
  const val = row[key];
  return typeof val === 'string' ? val : fallback;
}

function optStr(row: SqlRow, key: string): string | undefined {
  const val = row[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function num(row: SqlRow, key: string, fallback = 0): number {
  const val = row[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function parseOptions(raw: string): readonly DecisionOption[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: DecisionOption[] = [];
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec['id'] === 'string' && typeof rec['label'] === 'string') {
          out.push({
            id: rec['id'],
            label: rec['label'],
            tradeoff:
              typeof rec['tradeoff'] === 'string' ? rec['tradeoff'] : '',
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export interface UpstreamCommandHubOptions {
  readonly store: ForgeStore;
  readonly collab: RequirementsCollabEngine;
  readonly gateway: ModelGatewayEngine;
  readonly publish: (event: V4SseEvent) => void;
  readonly onEscalationSubmitted?: EscalationBridgeServiceOptions['onEscalationSubmitted'];
  readonly onEscalationResolved?: (
    event: EscalationResolutionResumeEvent,
  ) => void;
}

/**
 * Orchestration facade owning the Unified Typed Command Registry and the
 * Phase-1 upstream lifecycle (`ChangePacket`, `DecisionLedgerItem`, timeline
 * inline approvals, and progressive-disclosure Agent tool bundles).
 */
export class UpstreamCommandHub {
  private readonly db: DatabaseSync;
  private readonly store: ForgeStore;
  private readonly collab: RequirementsCollabEngine;
  private readonly gateway: ModelGatewayEngine;
  private readonly publish: (event: V4SseEvent) => void;
  readonly registry: CommandRegistry;
  readonly escalations: EscalationBridgeService;

  constructor(options: UpstreamCommandHubOptions) {
    this.store = options.store;
    this.db = options.store.db;
    this.collab = options.collab;
    this.gateway = options.gateway;
    this.publish = options.publish;
    this.escalations = new EscalationBridgeService(this.db, {
      onEscalationSubmitted: options.onEscalationSubmitted,
      onEscalationResolved: options.onEscalationResolved,
      afterCommit: cb => this.store.afterCommit(cb),
    });

    this.registry = new CommandRegistry({
      db: this.db,
      onPendingApprovalCreated: approval => this.postInlineApproval(approval),
      onApprovalChanged: (sessionId, commandId) => {
        this.syncResolvedApprovalEscalations(sessionId);
        this.publish({type: 'v4.command.updated', sessionId, commandId});
      },
      onCommandExecuted: audit => {
        this.publish({
          type: 'v4.command.updated',
          sessionId: audit.sessionId,
          commandId: audit.commandId,
        });
      },
    });

    this.registerPhaseOneCommands();
  }

  private syncResolvedApprovalEscalations(sessionId: string): void {
    const hasQuestions = this.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orch_questions' LIMIT 1",
      )
      .get();
    if (!hasQuestions) return;
    const rows = this.db
      .prepare(
        `SELECT q.linked_approval_id, a.status, a.decided_by, a.decision_note, a.response_kind
         FROM orch_questions q
         JOIN v4_command_approvals a ON a.approval_id = q.linked_approval_id
         WHERE q.status = 'pending'
           AND a.session_id = ?
           AND a.status IN ('approved', 'rejected', 'expired', 'stale')`,
      )
      .all(sessionId) as SqlRow[];
    for (const row of rows) {
      const approvalId = optStr(row, 'linked_approval_id');
      if (!approvalId) continue;
      const status = str(row, 'status', 'approved');
      const note = optStr(row, 'decision_note');
      const responseKind = optStr(row, 'response_kind');
      const decidedBy = optStr(row, 'decided_by');
      if (
        status === 'expired' ||
        status === 'stale' ||
        responseKind === 'auto' ||
        responseKind === 'worker-ended'
      ) {
        this.escalations.closeEscalationSilently({
          approvalId,
          reason: note || `Approval ${status}`,
          approvalStatus: status === 'expired' ? 'expired' : 'stale',
        });
        continue;
      }
      this.escalations.resolveEscalationIfLinked({
        approvalId,
        chosenOption: status,
        answerText: note || `Approval ${status}`,
        resolvedBy: responseKind === 'coordinator' ? 'coordinator' : 'human',
        actorId: decidedBy,
      });
    }
  }

  private postInlineApproval(
    approval: PendingApprovalRecord,
  ): string | undefined {
    try {
      const source = approval.sourcePostId
        ? this.approvalSourcePost(approval.sessionId, approval.sourcePostId)
        : null;
      const post = this.collab.postAgentNotice(approval.sessionId, {
        id: 'approval-item-' + approval.approvalId,
        channelId: source ? String(source.channel_id) : undefined,
        authorId: approval.actorId,
        authorName: 'Coordinator',
        modelLabel: `Approval Gate · ${approval.riskTier}`,
        content: approval.summary,
      });
      return post.id;
    } catch {
      return undefined;
    }
  }

  private approvalSourcePost(sessionId: string, postId: string) {
    return this.db
      .prepare(
        'SELECT channel_id FROM v4_collab_posts WHERE session_id=? AND id=?',
      )
      .get(sessionId, postId);
  }

  private mapPacketRow(row: SqlRow): ChangePacketRecord {
    return {
      id: str(row, 'id'),
      sessionId: str(row, 'session_id'),
      originMode: str(row, 'origin_mode') as ChangeOriginMode,
      tier: str(row, 'tier') as ChangeTier,
      stage: str(row, 'stage') as ChangeStage,
      title: str(row, 'title'),
      rawIntent: str(row, 'raw_intent'),
      revision: num(row, 'revision', 1),
      groundingSnapshotId: optStr(row, 'grounding_snapshot_id'),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
    };
  }

  private mapDecisionRow(row: SqlRow): DecisionLedgerItem {
    const postId = optStr(row, 'source_post_id');
    const choiceKey = optStr(row, 'choice_key');
    const post = postId
      ? this.findDecisionSource(str(row, 'session_id'), postId)
      : undefined;
    return {
      id: str(row, 'id'),
      sessionId: str(row, 'session_id'),
      packetId: str(row, 'packet_id'),
      question: str(row, 'question'),
      options: parseOptions(str(row, 'options_json', '[]')),
      recommendedOptionId: str(row, 'recommended_option_id'),
      reversibility: str(row, 'reversibility') as DecisionReversibility,
      status: str(row, 'status') as DecisionStatus,
      chosenOptionId: optStr(row, 'chosen_option_id'),
      rationale: optStr(row, 'rationale'),
      docAnchor: optStr(row, 'doc_anchor'),
      source:
        postId && choiceKey
          ? {
              postId,
              choiceKey,
              channelId: optStr(post ?? {}, 'channel_id'),
              parentPostId: optStr(post ?? {}, 'parent_post_id'),
            }
          : undefined,
      decidedBy: optStr(row, 'decided_by'),
      revision: num(row, 'revision', 1),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
    };
  }

  private findDecisionSource(
    sessionId: string,
    postId: string,
  ): SqlRow | undefined {
    return this.db
      .prepare(
        'SELECT channel_id, parent_post_id FROM v4_collab_posts WHERE session_id = ? AND id = ?',
      )
      .get(sessionId, postId);
  }

  listPackets(sessionId: string): readonly ChangePacketRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM v4_change_packets
         WHERE session_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(sessionId) as SqlRow[];
    return rows.map(r => this.mapPacketRow(r));
  }

  getPacket(
    sessionId: string,
    packetId: string,
  ): ChangePacketRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM v4_change_packets
         WHERE session_id = ? AND id = ? LIMIT 1`,
      )
      .get(sessionId, packetId) as SqlRow | undefined;
    return row ? this.mapPacketRow(row) : undefined;
  }

  private getPacketOrThrow(
    sessionId: string,
    packetId: string,
  ): ChangePacketRecord {
    const pkt = this.getPacket(sessionId, packetId);
    if (!pkt) {
      throw new ForgeError(
        'NOT_FOUND',
        `ChangePacket "${packetId}" not found`,
        404,
      );
    }
    return pkt;
  }

  listDecisions(
    sessionId: string,
    packetId?: string,
  ): readonly DecisionLedgerItem[] {
    const rows = packetId
      ? (this.db
          .prepare(
            `SELECT * FROM v4_decision_items
             WHERE session_id = ? AND packet_id = ?
             ORDER BY created_at ASC`,
          )
          .all(sessionId, packetId) as SqlRow[])
      : (this.db
          .prepare(
            `SELECT * FROM v4_decision_items
             WHERE session_id = ?
             ORDER BY created_at ASC`,
          )
          .all(sessionId) as SqlRow[]);
    return rows.map(r => this.mapDecisionRow(r));
  }

  getDecision(
    sessionId: string,
    decisionId: string,
  ): DecisionLedgerItem | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM v4_decision_items
         WHERE session_id = ? AND id = ? LIMIT 1`,
      )
      .get(sessionId, decisionId) as SqlRow | undefined;
    return row ? this.mapDecisionRow(row) : undefined;
  }

  private getDecisionOrThrow(
    sessionId: string,
    decisionId: string,
  ): DecisionLedgerItem {
    const item = this.getDecision(sessionId, decisionId);
    if (!item) {
      throw new ForgeError(
        'NOT_FOUND',
        `Decision "${decisionId}" not found`,
        404,
      );
    }
    return item;
  }

  private countOpenOneWayDoors(sessionId: string, packetId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM v4_decision_items
         WHERE session_id = ? AND packet_id = ?
           AND reversibility = 'one_way_door' AND status = 'open'`,
      )
      .get(sessionId, packetId) as SqlRow | undefined;
    return num(row ?? {}, 'cnt', 0);
  }

  private readKvSetting(key: string): unknown {
    const row = this.db
      .prepare('SELECT value_json FROM v4_settings_kv WHERE key = ? LIMIT 1')
      .get(key) as SqlRow | undefined;
    const raw = optStr(row ?? {}, 'value_json');
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  }

  private writeKvSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO v4_settings_kv (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), nowIso());
  }

  private registerPhaseOneCommands(): void {
    // ------------------------------------------------------------------------
    // HOT COMMANDS (<= 8 per Agent role — exposed in default compact bundle)
    // ------------------------------------------------------------------------
    this.registry.register({
      entry: {
        id: 'packet.create',
        domain: 'packet',
        summary:
          'Create a ChangePacket classified into T0..T3 from raw intent.',
        keywords: ['packet', 'create', 'intake', 'tier', 'change'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'hot',
        roles: ['pm', 'architect', 'master'],
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          packetId: {
            type: 'string',
            description: 'Optional deterministic packet id.',
            maxLength: 80,
          },
          title: {
            type: 'string',
            description: 'Short change title.',
            required: true,
            minLength: 2,
            maxLength: 200,
          },
          rawIntent: {
            type: 'string',
            description: 'User problem statement or feature request.',
            required: true,
            minLength: 2,
            maxLength: 16_000,
          },
          originMode: {
            type: 'string',
            description: 'Project context: greenfield or brownfield.',
            required: true,
            enum: ['greenfield', 'brownfield'],
          },
          tier: {
            type: 'string',
            description: 'Optional explicit blast-radius tier T0..T3.',
            enum: ['T0', 'T1', 'T2', 'T3'],
          },
          estimatedModulesTouched: {
            type: 'number',
            description: 'Estimated number of modules touched.',
            minimum: 0,
            maximum: 500,
          },
          touchesSchema: {
            type: 'boolean',
            description: 'Whether change alters persistent schema.',
          },
          touchesPublicApi: {
            type: 'boolean',
            description: 'Whether change alters public API contracts.',
          },
          touchesAuthOrPermissions: {
            type: 'boolean',
            description: 'Whether change touches auth or permissions.',
          },
          isCopyOrFlagOrLocalFix: {
            type: 'boolean',
            description: 'Whether change is copy, feature flag, or local fix.',
          },
          isNewProductBet: {
            type: 'boolean',
            description: 'Whether change launches a brand-new product bet.',
          },
        },
      },
      resolveTargetLockKey: (sessionId, args) =>
        `packet:${typeof args['packetId'] === 'string' ? args['packetId'] : sessionId}`,
      execute: (args, ctx) => {
        this.store.v4.getSessionOrThrow(ctx.sessionId);
        const packetId =
          typeof args['packetId'] === 'string' && args['packetId'].trim()
            ? args['packetId'].trim()
            : `pkt-${randomUUID().slice(0, 8)}`;
        const originMode = args['originMode'] as ChangeOriginMode;
        const classification = classifyChangeTier({
          originMode,
          estimatedModulesTouched:
            typeof args['estimatedModulesTouched'] === 'number'
              ? args['estimatedModulesTouched']
              : 1,
          touchesSchema: Boolean(args['touchesSchema']),
          touchesPublicApi: Boolean(args['touchesPublicApi']),
          touchesAuthOrPermissions: Boolean(args['touchesAuthOrPermissions']),
          isCopyOrFlagOrLocalFix: Boolean(args['isCopyOrFlagOrLocalFix']),
          isNewProductBet: Boolean(args['isNewProductBet']),
        });
        const tier =
          typeof args['tier'] === 'string'
            ? (args['tier'] as ChangeTier)
            : classification.tier;
        const now = nowIso();
        this.db
          .prepare(
            `INSERT INTO v4_change_packets
             (id, session_id, origin_mode, tier, stage, title, raw_intent, revision, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'intake', ?, ?, 1, ?, ?)`,
          )
          .run(
            packetId,
            ctx.sessionId,
            originMode,
            tier,
            String(args['title']).trim(),
            String(args['rawIntent']).trim(),
            now,
            now,
          );
        const packet = this.getPacketOrThrow(ctx.sessionId, packetId);
        return {
          output: {packet, reasons: classification.reasons},
          newRevision: packet.revision,
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'packet.tier.set',
        domain: 'packet',
        summary: 'Change the blast-radius tier (T0..T3) of a ChangePacket.',
        keywords: [
          'packet',
          'tier',
          'downgrade',
          'upgrade',
          't0',
          't1',
          't2',
          't3',
        ],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'hot',
        roles: ['pm', 'architect', 'master'],
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          packetId: {
            type: 'string',
            description: 'Target ChangePacket ID.',
            required: true,
          },
          tier: {
            type: 'string',
            description: 'New tier.',
            required: true,
            enum: ['T0', 'T1', 'T2', 'T3'],
          },
        },
      },
      resolveTargetLockKey: (_s, args) => `packet:${String(args['packetId'])}`,
      readRevision: (sessionId, args) =>
        this.getPacket(sessionId, String(args['packetId']))?.revision ?? 0,
      execute: (args, ctx) => {
        const pkt = this.getPacketOrThrow(
          ctx.sessionId,
          String(args['packetId']),
        );
        const nextTier = args['tier'] as ChangeTier;
        const nextRev = pkt.revision + 1;
        this.db
          .prepare(
            `UPDATE v4_change_packets
             SET tier = ?, revision = ?, updated_at = ?
             WHERE session_id = ? AND id = ?`,
          )
          .run(nextTier, nextRev, nowIso(), ctx.sessionId, pkt.id);
        return {
          output: this.getPacketOrThrow(ctx.sessionId, pkt.id),
          newRevision: nextRev,
          inverseCommand: {
            commandId: 'packet.tier.set',
            args: {packetId: pkt.id, tier: pkt.tier},
            targetLockKey: ctx.targetLockKey,
          },
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'packet.stage.advance',
        domain: 'packet',
        summary:
          'Advance or rewind a ChangePacket stage (use packet.spec.freeze to freeze specs).',
        keywords: ['packet', 'stage', 'advance', 'framed', 'prd_review'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'hot',
        roles: ['pm', 'architect', 'master'],
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          packetId: {
            type: 'string',
            description: 'Target ChangePacket ID.',
            required: true,
          },
          toStage: {
            type: 'string',
            description:
              'Optional target stage; defaults to next legal stage before spec_frozen.',
            enum: ['intake', 'framed', 'prd_review', 'spec_frozen', 'handoff'],
          },
        },
      },
      resolveTargetLockKey: (_s, args) => `packet:${String(args['packetId'])}`,
      readRevision: (sessionId, args) =>
        this.getPacket(sessionId, String(args['packetId']))?.revision ?? 0,
      precheck: (args, ctx) => {
        const pkt = this.getPacketOrThrow(
          ctx.sessionId,
          String(args['packetId']),
        );
        const target =
          typeof args['toStage'] === 'string'
            ? (args['toStage'] as ChangeStage)
            : nextStageForTier(pkt.tier, pkt.stage);
        if (!target) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            `Packet "${pkt.id}" has no next stage after ${pkt.stage}`,
            400,
          );
        }
        if (target === 'spec_frozen') {
          throw new ForgeError(
            'VALIDATION_ERROR',
            'Use packet.spec.freeze to transition into spec_frozen with approval gates',
            400,
          );
        }
        assertLegalStageTransition(pkt.tier, pkt.stage, target);
      },
      execute: (args, ctx) => {
        const pkt = this.getPacketOrThrow(
          ctx.sessionId,
          String(args['packetId']),
        );
        const target =
          typeof args['toStage'] === 'string'
            ? (args['toStage'] as ChangeStage)
            : nextStageForTier(pkt.tier, pkt.stage)!;
        const nextRev = pkt.revision + 1;
        this.db
          .prepare(
            `UPDATE v4_change_packets
             SET stage = ?, revision = ?, updated_at = ?
             WHERE session_id = ? AND id = ?`,
          )
          .run(target, nextRev, nowIso(), ctx.sessionId, pkt.id);
        return {
          output: this.getPacketOrThrow(ctx.sessionId, pkt.id),
          newRevision: nextRev,
          inverseCommand: {
            commandId: 'packet.stage.advance',
            args: {packetId: pkt.id, toStage: pkt.stage},
            targetLockKey: ctx.targetLockKey,
          },
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'packet.spec.freeze',
        domain: 'spec',
        summary:
          'Freeze executable spec for a ChangePacket (R2 milestone gate; requires 0 open one-way-door decisions).',
        keywords: ['spec', 'freeze', 'milestone', 'lock'],
        actorScope: 'human_and_agent',
        riskTier: 'R2_MILESTONE_CONFIRM',
        exposure: 'hot',
        roles: ['architect', 'master'],
        timelineProjection: 'inline_approval',
        argSchema: {
          packetId: {
            type: 'string',
            description: 'Target ChangePacket ID.',
            required: true,
          },
        },
      },
      resolveTargetLockKey: (_s, args) => `packet:${String(args['packetId'])}`,
      readRevision: (sessionId, args) =>
        this.getPacket(sessionId, String(args['packetId']))?.revision ?? 0,
      formatApprovalSummary: args =>
        `Freeze specification for packet ${String(args['packetId'])} and lock downstream build handoff.`,
      precheck: (args, ctx) => {
        const pkt = this.getPacketOrThrow(
          ctx.sessionId,
          String(args['packetId']),
        );
        assertLegalStageTransition(pkt.tier, pkt.stage, 'spec_frozen');
        const openIrreversible = this.countOpenOneWayDoors(
          ctx.sessionId,
          pkt.id,
        );
        if (openIrreversible > 0) {
          throw new ForgeError(
            'GATE_FAILED',
            `Cannot freeze spec: ${openIrreversible} open one_way_door decision(s) remain unresolved`,
            400,
          );
        }
      },
      execute: (args, ctx) => {
        const pkt = this.getPacketOrThrow(
          ctx.sessionId,
          String(args['packetId']),
        );
        const nextRev = pkt.revision + 1;
        this.db
          .prepare(
            `UPDATE v4_change_packets
             SET stage = 'spec_frozen', revision = ?, updated_at = ?
             WHERE session_id = ? AND id = ?`,
          )
          .run(nextRev, nowIso(), ctx.sessionId, pkt.id);
        return {
          output: this.getPacketOrThrow(ctx.sessionId, pkt.id),
          newRevision: nextRev,
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'decision.item.open',
        domain: 'decision',
        summary:
          'Record an explicit ambiguous assumption or tradeoff into the DecisionLedger.',
        keywords: [
          'decision',
          'open',
          'assumption',
          'tradeoff',
          'one_way_door',
        ],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'hot',
        roles: ['pm', 'architect', 'reviewer', 'master'],
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          decisionId: {
            type: 'string',
            description: 'Optional deterministic decision id.',
            maxLength: 80,
          },
          packetId: {
            type: 'string',
            description: 'Parent ChangePacket ID.',
            required: true,
          },
          question: {
            type: 'string',
            description: 'Clear binary or multi-option decision question.',
            required: true,
            minLength: 4,
            maxLength: 1000,
          },
          options: {
            type: 'array',
            description: '2..4 options with id, label, and tradeoff.',
            required: true,
          },
          recommendedOptionId: {
            type: 'string',
            description: 'Recommended default option id.',
            required: true,
          },
          reversibility: {
            type: 'string',
            description: 'one_way_door (human required) or two_way_door.',
            required: true,
            enum: ['one_way_door', 'two_way_door'],
          },
          docAnchor: {
            type: 'string',
            description: 'Optional Design Doc section anchor.',
            maxLength: 120,
          },
          sourcePostId: {
            type: 'string',
            description: 'Original project post ID.',
            maxLength: 120,
          },
          sourceChannelId: {
            type: 'string',
            description: 'Channel of the original post.',
            maxLength: 120,
          },
          choiceKey: {
            type: 'string',
            description: 'Stable key for this choice on the original post.',
            maxLength: 100,
          },
        },
      },
      resolveTargetLockKey: (sessionId, args) =>
        typeof args['sourcePostId'] === 'string' &&
        typeof args['choiceKey'] === 'string'
          ? `decision-source:${JSON.stringify([sessionId, args['sourcePostId'].trim(), args['choiceKey'].trim()])}`
          : `decision:${typeof args['decisionId'] === 'string' ? args['decisionId'] : sessionId}`,
      execute: (args, ctx) => {
        const packet = this.getPacketOrThrow(
          ctx.sessionId,
          String(args['packetId']),
        );
        const sourcePostId =
          typeof args['sourcePostId'] === 'string'
            ? args['sourcePostId'].trim()
            : '';
        const choiceKey =
          typeof args['choiceKey'] === 'string' ? args['choiceKey'].trim() : '';
        if (
          Boolean(sourcePostId) !== Boolean(choiceKey) ||
          (args['sourceChannelId'] && !sourcePostId)
        ) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            'A sourced decision requires a post and choice key.',
            400,
          );
        }
        if (sourcePostId) {
          const source = this.findDecisionSource(ctx.sessionId, sourcePostId);
          if (
            !source ||
            (args['sourceChannelId'] &&
              source['channel_id'] !== args['sourceChannelId'])
          ) {
            throw new ForgeError(
              'NOT_FOUND',
              'The source post is unavailable in this session and channel.',
              404,
            );
          }
        }
        const rawOptions = args['options'] as unknown[];
        const options: DecisionOption[] = [];
        for (const item of rawOptions) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            if (
              typeof rec['id'] === 'string' &&
              typeof rec['label'] === 'string'
            ) {
              options.push({
                id: rec['id'],
                label: rec['label'],
                tradeoff:
                  typeof rec['tradeoff'] === 'string' ? rec['tradeoff'] : '',
              });
            }
          }
        }
        if (
          options.length < 2 ||
          options.length > 4 ||
          new Set(options.map(option => option.id)).size !== options.length
        ) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            'Decision must include 2–4 distinct valid options',
            400,
          );
        }
        const recId = String(args['recommendedOptionId']);
        if (!options.some(o => o.id === recId)) {
          throw new ForgeError(
            'VALIDATION_ERROR',
            `recommendedOptionId "${recId}" must match one of the options`,
            400,
          );
        }
        if (sourcePostId) {
          const existing = this.db
            .prepare(
              'SELECT * FROM v4_decision_items WHERE session_id = ? AND source_post_id = ? AND choice_key = ?',
            )
            .get(ctx.sessionId, sourcePostId, choiceKey);
          if (existing) {
            const item = this.mapDecisionRow(existing);
            if (
              item.packetId !== packet.id ||
              item.question !== String(args['question']).trim() ||
              item.reversibility !== args['reversibility'] ||
              item.recommendedOptionId !== recId ||
              JSON.stringify(item.options) !== JSON.stringify(options)
            ) {
              throw new ForgeError(
                'VALIDATION_ERROR',
                'This source choice already belongs to another decision.',
                409,
              );
            }
            return {output: item, newRevision: item.revision};
          }
          if (packet.stage === 'spec_frozen' || packet.stage === 'handoff') {
            throw new ForgeError(
              'GATE_FAILED',
              'This change packet has already passed spec freeze.',
              400,
            );
          }
        }
        const decisionId =
          typeof args['decisionId'] === 'string' && args['decisionId'].trim()
            ? args['decisionId'].trim()
            : `dec-${randomUUID().slice(0, 8)}`;
        const now = nowIso();
        this.db
          .prepare(
            `INSERT INTO v4_decision_items
             (id, session_id, packet_id, question, options_json, recommended_option_id,
              reversibility, status, doc_anchor, source_post_id, choice_key, revision, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, 1, ?, ?)`,
          )
          .run(
            decisionId,
            ctx.sessionId,
            String(args['packetId']),
            String(args['question']).trim(),
            JSON.stringify(options),
            recId,
            String(args['reversibility']),
            typeof args['docAnchor'] === 'string' ? args['docAnchor'] : null,
            sourcePostId || null,
            choiceKey || null,
            now,
            now,
          );
        const created = this.getDecisionOrThrow(ctx.sessionId, decisionId);
        return {
          output: created,
          newRevision: created.revision,
          inverseCommand: {
            commandId: 'decision.item.resolve',
            args: {
              decisionId,
              status: 'deferred',
              rationale: 'Reverted via undo',
            },
          },
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'decision.item.resolve',
        domain: 'decision',
        summary:
          'Resolve, defer, or reopen a DecisionLedgerItem (one_way_door requires a human actor).',
        keywords: ['decision', 'resolve', 'choose', 'defer', 'reopen'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'hot',
        roles: ['pm', 'architect', 'master'],
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          decisionId: {
            type: 'string',
            description: 'Target decision ID.',
            required: true,
          },
          chosenOptionId: {
            type: 'string',
            description: 'Chosen option ID when status is decided.',
          },
          status: {
            type: 'string',
            description: 'Target status (decided, deferred, or open).',
            enum: ['decided', 'deferred', 'open'],
          },
          rationale: {
            type: 'string',
            description: 'Short explanation for the decision.',
            maxLength: 2000,
          },
        },
      },
      resolveTargetLockKey: (_s, args) =>
        `decision:${String(args['decisionId'])}`,
      readRevision: (sessionId, args) =>
        this.getDecision(sessionId, String(args['decisionId']))?.revision ?? 0,
      precheck: (args, ctx) => {
        const item = this.getDecisionOrThrow(
          ctx.sessionId,
          String(args['decisionId']),
        );
        const nextStatus = (
          typeof args['status'] === 'string' ? args['status'] : 'decided'
        ) as DecisionStatus;
        if (
          item.reversibility === 'one_way_door' &&
          nextStatus === 'decided' &&
          ctx.actor.kind !== 'human'
        ) {
          throw new ForgeError(
            'POLICY_DENIED',
            `Only a human actor may decide one_way_door decision "${item.id}"`,
            403,
            {commandErrorCode: 'FORBIDDEN_ACTOR_SCOPE'},
          );
        }
        if (
          (nextStatus === 'decided' || nextStatus === 'deferred') &&
          ctx.actor.kind !== 'human'
        ) {
          const linked = this.escalations.findLinkedEscalation({
            decisionId: item.id,
          });
          if (linked && !linked.coordinatorMayAllow) {
            throw new ForgeError(
              'POLICY_DENIED',
              `Escalation "${linked.questionId}" linked to decision "${item.id}" requires human resolution.`,
              403,
              {commandErrorCode: 'FORBIDDEN_ACTOR_SCOPE'},
            );
          }
        }
        if (nextStatus === 'decided') {
          if (item.source && item.status !== 'open') {
            throw new ForgeError(
              'GATE_FAILED',
              'This decision already has a result.',
              409,
              {commandErrorCode: 'CONFLICT_STALE_REVISION'},
            );
          }
          if (item.source && typeof args['chosenOptionId'] !== 'string') {
            throw new ForgeError(
              'VALIDATION_ERROR',
              'Choose a recorded option explicitly.',
              400,
            );
          }
          const chosen =
            typeof args['chosenOptionId'] === 'string'
              ? args['chosenOptionId']
              : item.recommendedOptionId;
          if (!item.options.some(o => o.id === chosen)) {
            throw new ForgeError(
              'VALIDATION_ERROR',
              `chosenOptionId "${chosen}" is not a valid option for decision "${item.id}"`,
              400,
            );
          }
        }
      },
      execute: (args, ctx) => {
        const item = this.getDecisionOrThrow(
          ctx.sessionId,
          String(args['decisionId']),
        );
        const nextStatus = (
          typeof args['status'] === 'string' ? args['status'] : 'decided'
        ) as DecisionStatus;
        const chosen =
          nextStatus === 'decided'
            ? typeof args['chosenOptionId'] === 'string'
              ? args['chosenOptionId']
              : item.recommendedOptionId
            : null;
        const rationale =
          typeof args['rationale'] === 'string' ? args['rationale'] : null;
        const nextRev = item.revision + 1;
        const updatedDecision = this.store.atomic(() => {
          this.db
            .prepare(
              `UPDATE v4_decision_items
               SET status = ?, chosen_option_id = ?, rationale = ?, decided_by = ?,
                   revision = ?, updated_at = ?
               WHERE session_id = ? AND id = ?`,
            )
            .run(
              nextStatus,
              chosen,
              rationale,
              nextStatus === 'open' ? null : ctx.actor.id,
              nextRev,
              nowIso(),
              ctx.sessionId,
              item.id,
            );
          try {
            if (nextStatus === 'decided' || nextStatus === 'deferred') {
              const chosenLabel =
                item.options.find(o => o.id === chosen)?.label ??
                (nextStatus === 'deferred' ? '已延后' : '已决定');
              const note = rationale
                ? `已在 Bot 主对话处理 · ${chosenLabel}（${rationale.slice(0, 120)}）`
                : `已在 Bot 主对话处理 · ${chosenLabel}`;
              this.db
                .prepare(
                  `UPDATE v4_inbox_items
                   SET read = 1, resolved = 1, resolution_note = ?
                   WHERE entity_type = 'decision' AND entity_id = ? AND resolved = 0`,
                )
                .run(note, item.id);
            } else if (nextStatus === 'open') {
              this.db
                .prepare(
                  `UPDATE v4_inbox_items
                   SET resolved = 0, resolution_note = NULL
                   WHERE entity_type = 'decision' AND entity_id = ?`,
                )
                .run(item.id);
            }
          } catch {
            // Minimal test databases may not initialize v4_inbox_items.
          }
          if (nextStatus === 'decided' || nextStatus === 'deferred') {
            const chosenOption =
              chosen ??
              (nextStatus === 'deferred'
                ? 'deferred'
                : item.recommendedOptionId);
            const chosenLabel =
              item.options.find(o => o.id === chosen)?.label ?? chosenOption;
            const answerText = rationale?.trim()
              ? `${chosenLabel}: ${rationale.trim()}`
              : chosenLabel;
            this.escalations.resolveEscalationIfLinked({
              decisionId: item.id,
              chosenOption,
              answerText,
              resolvedBy: ctx.actor.kind === 'human' ? 'human' : 'coordinator',
              actorId: ctx.actor.id,
            });
          }
          return this.getDecisionOrThrow(ctx.sessionId, item.id);
        });
        return {
          output: updatedDecision,
          newRevision: nextRev,
          inverseCommand: {
            commandId: 'decision.item.resolve',
            args: {
              decisionId: item.id,
              status: item.status,
              ...(item.chosenOptionId
                ? {chosenOptionId: item.chosenOptionId}
                : {}),
            },
            targetLockKey: ctx.targetLockKey,
          },
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'feed.post.create',
        domain: 'feed',
        summary: 'Post a status update or question in the unified timeline.',
        keywords: ['feed', 'post', 'thread', 'reply', 'message'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'hot',
        roles: ['pm', 'architect', 'reviewer', 'engineer', 'master'],
        timelineProjection: 'silent',
        argSchema: {
          content: {
            type: 'string',
            description: 'Markdown post body.',
            required: true,
            minLength: 1,
            maxLength: 8000,
          },
          channelId: {
            type: 'string',
            description: 'Optional target channel ID.',
          },
          parentPostId: {
            type: 'string',
            description: 'Optional parent post ID to reply inside a thread.',
          },
        },
      },
      resolveTargetLockKey: sessionId => `feed:${sessionId}`,
      execute: (args, ctx) => {
        const post = this.collab.postAgentNotice(ctx.sessionId, {
          content: String(args['content']),
          channelId:
            typeof args['channelId'] === 'string'
              ? args['channelId']
              : undefined,
          parentPostId:
            typeof args['parentPostId'] === 'string'
              ? args['parentPostId']
              : (ctx.threadId ?? null),
          authorId: ctx.actor.id,
          authorName: ctx.actor.name ?? ctx.actor.id,
        });
        return {output: post};
      },
    });

    this.registry.register({
      entry: {
        id: 'doc.suggestion.propose',
        domain: 'doc',
        summary:
          'Propose a non-destructive suggestion / anchored comment on a Design Doc section.',
        keywords: ['doc', 'suggest', 'comment', 'prd', 'section'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'hot',
        roles: ['pm', 'architect', 'reviewer', 'master'],
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          blockId: {
            type: 'string',
            description: 'Target Design Doc block ID.',
            required: true,
          },
          text: {
            type: 'string',
            description: 'Comment or rationale text.',
            required: true,
            minLength: 2,
            maxLength: 2000,
          },
          suggestedReplacement: {
            type: 'string',
            description: 'Optional proposed replacement markdown.',
            maxLength: 4000,
          },
        },
      },
      resolveTargetLockKey: (_s, args) => `doc:blk:${String(args['blockId'])}`,
      execute: async (args, ctx) => {
        const doc = await this.collab.addDocBlockComment(
          ctx.sessionId,
          String(args['blockId']),
          {
            text: String(args['text']),
            authorName: ctx.actor.name ?? ctx.actor.id,
            suggestedReplacement:
              typeof args['suggestedReplacement'] === 'string'
                ? args['suggestedReplacement']
                : undefined,
            queuedForSteering: true,
          },
        );
        return {output: {revision: doc.revision}, newRevision: doc.revision};
      },
    });

    // ------------------------------------------------------------------------
    // CATALOG COMMANDS (Long-tail: 0 prompt tokens; discovered on demand)
    // ------------------------------------------------------------------------
    this.registry.register({
      entry: {
        id: 'ui.theme.set',
        domain: 'ui',
        summary: 'Switch studio appearance between light and dark theme.',
        keywords: ['theme', 'dark', 'light', 'appearance', 'ui'],
        actorScope: 'human_and_agent',
        riskTier: 'R0_VIEW_OR_READ',
        exposure: 'catalog',
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          theme: {
            type: 'string',
            description: 'Target color theme.',
            required: true,
            enum: ['light', 'dark'],
          },
        },
      },
      resolveTargetLockKey: () => 'ui:theme',
      execute: args => {
        const prev = this.readKvSetting('ui.theme');
        const prevTheme = prev === 'dark' ? 'dark' : 'light';
        const nextTheme = args['theme'] === 'dark' ? 'dark' : 'light';
        this.writeKvSetting('ui.theme', nextTheme);
        return {
          output: {theme: nextTheme, previousTheme: prevTheme},
          inverseCommand: {
            commandId: 'ui.theme.set',
            args: {theme: prevTheme},
            targetLockKey: 'ui:theme',
          },
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'ui.locale.set',
        domain: 'ui',
        summary:
          'Switch studio interface language between English and Chinese.',
        keywords: ['language', 'locale', 'english', 'chinese', 'en', 'zh'],
        actorScope: 'human_and_agent',
        riskTier: 'R0_VIEW_OR_READ',
        exposure: 'catalog',
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          language: {
            type: 'string',
            description: 'Target locale code.',
            required: true,
            enum: ['en', 'zh-CN'],
          },
        },
      },
      resolveTargetLockKey: () => 'ui:locale',
      execute: args => {
        const prev = this.readKvSetting('ui.locale');
        const prevLang = prev === 'zh-CN' ? 'zh-CN' : 'en';
        const nextLang = args['language'] === 'zh-CN' ? 'zh-CN' : 'en';
        this.writeKvSetting('ui.locale', nextLang);
        return {
          output: {language: nextLang, previousLanguage: prevLang},
          inverseCommand: {
            commandId: 'ui.locale.set',
            args: {language: prevLang},
            targetLockKey: 'ui:locale',
          },
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'ui.drawer.toggle',
        domain: 'ui',
        summary: 'Open, focus, or collapse the right-hand artifact drawer.',
        keywords: ['drawer', 'panel', 'inspector', 'doc', 'diff', 'board'],
        actorScope: 'human_and_agent',
        riskTier: 'R0_VIEW_OR_READ',
        exposure: 'catalog',
        timelineProjection: 'silent',
        argSchema: {
          open: {
            type: 'boolean',
            description: 'Whether drawer is open.',
            required: true,
          },
          tab: {
            type: 'string',
            description: 'Optional artifact tab id.',
            enum: [
              'doc',
              'thread',
              'board',
              'preview',
              'changes',
              'tasks',
              'verify',
              'kernels',
            ],
          },
        },
      },
      resolveTargetLockKey: () => 'ui:drawer',
      execute: args => {
        const nextState = {
          open: Boolean(args['open']),
          tab: typeof args['tab'] === 'string' ? args['tab'] : 'doc',
        };
        this.writeKvSetting('ui.drawer', nextState);
        return {output: nextState};
      },
    });

    this.registry.register({
      entry: {
        id: 'ui.timeline.scrollTo',
        domain: 'ui',
        summary: 'Scroll main timeline to a specific post or approval anchor.',
        keywords: ['scroll', 'jump', 'timeline', 'post', 'approval'],
        actorScope: 'human_and_agent',
        riskTier: 'R0_VIEW_OR_READ',
        exposure: 'catalog',
        timelineProjection: 'silent',
        argSchema: {
          postId: {
            type: 'string',
            description: 'Target post or approval ID to focus.',
            required: true,
          },
        },
      },
      resolveTargetLockKey: sessionId => `ui:scroll:${sessionId}`,
      execute: args => ({output: {scrolledTo: String(args['postId'])}}),
    });

    this.registry.register({
      entry: {
        id: 'decision.defaults.acceptAll',
        domain: 'decision',
        summary:
          'Batch-accept all open low-risk two_way_door decisions using their recommended options.',
        keywords: ['decision', 'batch', 'accept', 'two_way_door', 'defaults'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'catalog',
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          packetId: {
            type: 'string',
            description: 'Target ChangePacket ID.',
            required: true,
          },
        },
      },
      resolveTargetLockKey: (_s, args) =>
        `decision:defaults:${String(args['packetId'])}`,
      precheck: (args, ctx) => {
        if (ctx.actor.kind === 'human') return;
        const packetId = String(args['packetId']);
        const openTwoWay = this.listDecisions(ctx.sessionId, packetId).filter(
          d => d.status === 'open' && d.reversibility === 'two_way_door',
        );
        for (const item of openTwoWay) {
          const linked = this.escalations.findLinkedEscalation({
            decisionId: item.id,
          });
          if (linked && !linked.coordinatorMayAllow) {
            throw new ForgeError(
              'POLICY_DENIED',
              `Escalation "${linked.questionId}" linked to decision "${item.id}" requires human resolution.`,
              403,
              {commandErrorCode: 'FORBIDDEN_ACTOR_SCOPE'},
            );
          }
        }
      },
      execute: (args, ctx) => {
        const packetId = String(args['packetId']);
        const acceptedIds = this.store.atomic(() => {
          const openTwoWay = this.listDecisions(ctx.sessionId, packetId).filter(
            d => d.status === 'open' && d.reversibility === 'two_way_door',
          );
          const now = nowIso();
          const ids: string[] = [];
          for (const item of openTwoWay) {
            this.db
              .prepare(
                `UPDATE v4_decision_items
                 SET status = 'decided', chosen_option_id = ?, rationale = ?,
                     decided_by = ?, revision = revision + 1, updated_at = ?
                 WHERE session_id = ? AND id = ?`,
              )
              .run(
                item.recommendedOptionId,
                'Accepted low-risk default',
                ctx.actor.id,
                now,
                ctx.sessionId,
                item.id,
              );
            this.escalations.resolveEscalationIfLinked({
              decisionId: item.id,
              chosenOption: item.recommendedOptionId,
              answerText: 'Accepted low-risk default',
              resolvedBy: ctx.actor.kind === 'human' ? 'human' : 'coordinator',
              actorId: ctx.actor.id,
            });
            ids.push(item.id);
          }
          return ids;
        });
        return {
          output: {packetId, acceptedCount: acceptedIds.length, acceptedIds},
        };
      },
    });

    this.registry.register({
      entry: {
        id: 'model.route.set',
        domain: 'model',
        summary:
          'Switch active routing profile or bind a specific model to an Agent persona.',
        keywords: ['model', 'route', 'profile', 'agent', 'provider', 'gateway'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'catalog',
        timelineProjection: 'receipt_with_undo',
        argSchema: {
          profileId: {
            type: 'string',
            description: 'Named routing profile ID to activate.',
          },
          agentId: {
            type: 'string',
            description: 'Agent persona ID to rebind directly.',
          },
          bindingKind: {
            type: 'string',
            description: 'Agent binding kind.',
            enum: ['direct_model', 'routing_group', 'cli_harness'],
          },
          providerId: {
            type: 'string',
            description: 'Model provider ID.',
          },
          modelId: {
            type: 'string',
            description: 'Model ID.',
          },
        },
      },
      resolveTargetLockKey: (_s, args) =>
        typeof args['agentId'] === 'string'
          ? `model:agent:${args['agentId']}`
          : 'model:profile',
      execute: args => {
        if (typeof args['profileId'] === 'string') {
          const prevProfile = this.gateway.listProfiles().find(p => p.active);
          const snap = this.gateway.activateProfile(args['profileId']);
          return {
            output: {
              activeProfileId: args['profileId'],
              count: snap.profiles.length,
            },
            inverseCommand: prevProfile
              ? {
                  commandId: 'model.route.set',
                  args: {profileId: prevProfile.id},
                  targetLockKey: 'model:profile',
                }
              : undefined,
          };
        }
        if (typeof args['agentId'] === 'string') {
          const agentId = args['agentId'];
          const prevAgent = this.gateway
            .listAgents()
            .find(a => a.id === agentId);
          const updated = this.gateway.updateAgentBinding(agentId, {
            bindingKind:
              typeof args['bindingKind'] === 'string'
                ? (args['bindingKind'] as AgentBindingKind)
                : undefined,
            providerId:
              typeof args['providerId'] === 'string'
                ? args['providerId']
                : undefined,
            modelId:
              typeof args['modelId'] === 'string' ? args['modelId'] : undefined,
          });
          return {
            output: updated,
            inverseCommand: prevAgent
              ? {
                  commandId: 'model.route.set',
                  args: {
                    agentId,
                    bindingKind: prevAgent.bindingKind,
                    ...(prevAgent.providerId
                      ? {providerId: prevAgent.providerId}
                      : {}),
                    ...(prevAgent.modelId ? {modelId: prevAgent.modelId} : {}),
                  },
                  targetLockKey: `model:agent:${agentId}`,
                }
              : undefined,
          };
        }
        throw new ForgeError(
          'VALIDATION_ERROR',
          'Provide either profileId or agentId for model.route.set',
          400,
        );
      },
    });

    this.registry.register({
      entry: {
        id: 'doc.block.edit',
        domain: 'doc',
        summary:
          'Directly rewrite canonical text in a Design Doc block (R2 confirmation when called by Agent).',
        keywords: ['doc', 'edit', 'rewrite', 'block', 'prd'],
        actorScope: 'human_and_agent',
        riskTier: 'R2_MILESTONE_CONFIRM',
        exposure: 'catalog',
        timelineProjection: 'inline_approval',
        argSchema: {
          blockId: {
            type: 'string',
            description: 'Target document block ID.',
            required: true,
          },
          markdown: {
            type: 'string',
            description: 'Replacement block markdown.',
            required: true,
            minLength: 1,
            maxLength: 32_000,
          },
          title: {
            type: 'string',
            description: 'Optional new section title.',
          },
        },
      },
      coordinatorMayAllow: true,
      resolveTargetLockKey: (_s, args) => `doc:blk:${String(args['blockId'])}`,
      readRevision: (sessionId, args) => {
        try {
          const doc = this.collab.getCollabDoc(sessionId);
          return (
            doc.blocks.find(b => b.id === String(args['blockId']))?.revision ??
            doc.revision
          );
        } catch {
          return 0;
        }
      },
      formatApprovalSummary: args =>
        `Apply canonical edit to Design Doc block ${String(args['blockId'])}.`,
      execute: (args, ctx) => {
        const doc = this.collab.updateDocBlock(
          ctx.sessionId,
          String(args['blockId']),
          {
            markdown: String(args['markdown']),
            title:
              typeof args['title'] === 'string' ? args['title'] : undefined,
            authorId: ctx.actor.id,
            authorName: ctx.actor.name ?? ctx.actor.id,
            authorKind: ctx.actor.kind === 'human' ? 'human' : 'agent',
          },
        );
        return {output: {revision: doc.revision}, newRevision: doc.revision};
      },
    });

    this.registry.register({
      entry: {
        id: 'system.command.undo',
        domain: 'system',
        summary: 'Undo a previous reversible R1/R0 command execution.',
        keywords: ['undo', 'revert', 'rollback', 'system'],
        actorScope: 'human_and_agent',
        riskTier: 'R1_REVERSIBLE_MUTATION',
        exposure: 'catalog',
        timelineProjection: 'silent',
        argSchema: {
          executionId: {
            type: 'string',
            description: 'Execution ID of the prior command to undo.',
            required: true,
          },
        },
      },
      resolveTargetLockKey: (_s, args) => `undo:${String(args['executionId'])}`,
      execute: async (args, ctx) => {
        const out = await this.registry.undo({
          sessionId: ctx.sessionId,
          executionId: String(args['executionId']),
          actor: ctx.actor,
        });
        return {output: out};
      },
    });

    this.registry.register({
      entry: {
        id: WORKER_PERMISSION_ESCALATION_COMMAND_ID,
        domain: 'policy',
        summary: 'Approve or reject a worker permission escalation request.',
        keywords: ['worker', 'permission', 'escalation', 'approval'],
        actorScope: 'human_and_agent',
        riskTier: 'R2_MILESTONE_CONFIRM',
        exposure: 'catalog',
        timelineProjection: 'inline_approval',
        argSchema: {
          questionId: {
            type: 'string',
            description: 'Linked escalation question ID.',
            required: true,
          },
          runId: {
            type: 'string',
            description: 'Orchestration run ID.',
          },
          dispatchId: {
            type: 'string',
            description: 'Worker dispatch ID.',
          },
          threadId: {
            type: 'string',
            description: 'Worker thread ID.',
          },
          requestedScope: {
            type: 'array',
            description: 'Requested additional file paths.',
          },
          requestedCommand: {
            type: 'string',
            description: 'Requested shell command.',
          },
          detail: {
            type: 'string',
            description: 'Sanitized escalation detail.',
          },
          coordinatorMayAllow: {
            type: 'boolean',
            description: 'Whether coordinator auto-approval is permitted.',
          },
          redactionCrossedNewline: {
            type: 'boolean',
            description: 'Whether secret masking crossed a newline boundary.',
          },
        },
      },
      coordinatorMayAllow: true,
      resolveTargetLockKey: (_s, args) =>
        `worker:permission:${String(args['dispatchId'] ?? '')}:${String(args['questionId'] ?? '')}`,
      readRevision: () => 1,
      execute: args => ({
        output: {
          questionId: String(args['questionId'] ?? ''),
          approved: true,
        },
        newRevision: 2,
      }),
    });

    // ------------------------------------------------------------------------
    // HUMAN-ONLY COMMANDS (Structurally invisible & blocked from Agent callers)
    // ------------------------------------------------------------------------
    this.registry.register({
      entry: {
        id: 'policy.risk.override',
        domain: 'policy',
        summary:
          'Modify command safety thresholds or permission overrides (human only).',
        keywords: ['policy', 'security', 'permission', 'override'],
        actorScope: 'human_only',
        riskTier: 'R3_EXTERNAL_OR_DESTRUCTIVE',
        exposure: 'human_only',
        timelineProjection: 'inline_approval',
        argSchema: {
          key: {
            type: 'string',
            description: 'Policy key name.',
            required: true,
            minLength: 2,
            maxLength: 80,
          },
          value: {
            type: 'string',
            description: 'Policy override value.',
            required: true,
            maxLength: 500,
          },
        },
      },
      resolveTargetLockKey: (_s, args) => `policy:${String(args['key'])}`,
      execute: args => {
        const key = String(args['key']);
        const value = String(args['value']);
        this.writeKvSetting(`policy.${key}`, value);
        return {output: {key, value}};
      },
    });
  }
}

export type {KernelId};
