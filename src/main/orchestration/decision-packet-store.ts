import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {SelfContainedDecisionPacket} from '../../shared/foundation-signals.ts';
import {ForgeError} from '../../shared/errors.ts';
import {DEFAULT_QUESTION_STALE_MS} from './wip-governor.ts';

export class SelfContainedDecisionPacketStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS foundation_decision_packets (
        id TEXT PRIMARY KEY,
        project_path TEXT NOT NULL,
        title TEXT NOT NULL,
        background TEXT NOT NULL,
        scope TEXT NOT NULL,
        recommended_option TEXT NOT NULL,
        alternatives_json TEXT NOT NULL,
        safe_default_action TEXT NOT NULL,
        sla_expires_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        chosen_option TEXT,
        resolved_by TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_foundation_decision_packets_project
        ON foundation_decision_packets (project_path, status, sla_expires_at);
    `);
  }

  private mapRow(row: Record<string, unknown>): SelfContainedDecisionPacket {
    let alternatives: SelfContainedDecisionPacket['alternatives'] = [];
    try {
      alternatives = JSON.parse(
        String(row.alternatives_json ?? '[]'),
      ) as SelfContainedDecisionPacket['alternatives'];
    } catch {
      alternatives = [];
    }
    return {
      id: String(row.id),
      projectPath: String(row.project_path),
      title: String(row.title),
      background: String(row.background),
      scope: String(row.scope),
      recommendedOption: String(row.recommended_option),
      alternatives,
      safeDefaultAction: String(row.safe_default_action),
      slaExpiresAt: String(row.sla_expires_at),
      status: String(row.status) as SelfContainedDecisionPacket['status'],
      chosenOption: row.chosen_option ? String(row.chosen_option) : null,
      resolvedBy: row.resolved_by ? String(row.resolved_by) : null,
      createdAt: String(row.created_at),
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    };
  }

  create(input: {
    readonly projectPath: string;
    readonly title: string;
    readonly background: string;
    readonly scope: string;
    readonly recommendedOption: string;
    readonly alternatives: readonly {
      readonly id: string;
      readonly label: string;
      readonly tradeoff: string;
    }[];
    readonly safeDefaultAction: string;
    readonly slaMs?: number;
  }): SelfContainedDecisionPacket {
    if (!input.title.trim() || !input.background.trim()) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Decision packet requires self-contained title and background.',
      );
    }
    if (!input.recommendedOption.trim() || !input.safeDefaultAction.trim()) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        'Decision packet requires recommendedOption and safeDefaultAction.',
      );
    }
    const id = `DEC-${randomUUID().slice(0, 8)}`;
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const slaExpiresAt = new Date(
      nowMs + Math.max(1_000, input.slaMs ?? DEFAULT_QUESTION_STALE_MS),
    ).toISOString();

    this.db
      .prepare(
        `INSERT INTO foundation_decision_packets (
          id, project_path, title, background, scope, recommended_option,
          alternatives_json, safe_default_action, sla_expires_at, status,
          chosen_option, resolved_by, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, NULL)`,
      )
      .run(
        id,
        input.projectPath.trim(),
        input.title.trim(),
        input.background.trim(),
        input.scope.trim() || 'workspace',
        input.recommendedOption.trim(),
        JSON.stringify(input.alternatives),
        input.safeDefaultAction.trim(),
        slaExpiresAt,
        createdAt,
      );
    return this.getOrThrow(id);
  }

  getOrThrow(id: string): SelfContainedDecisionPacket {
    const row = this.db
      .prepare('SELECT * FROM foundation_decision_packets WHERE id=?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) {
      throw new ForgeError(
        'NOT_FOUND',
        `Decision packet not found: ${id}`,
        404,
      );
    }
    return this.mapRow(row);
  }

  sweepExpired(nowIso = new Date().toISOString()): number {
    const res = this.db
      .prepare(
        "UPDATE foundation_decision_packets SET status='stale' WHERE status='open' AND sla_expires_at <= ?",
      )
      .run(nowIso);
    return Number(res.changes ?? 0);
  }

  resolve(
    id: string,
    input: {
      readonly chosenOption: string;
      readonly resolvedBy: string;
    },
  ): SelfContainedDecisionPacket {
    const current = this.getOrThrow(id);
    if (current.status === 'resolved') {
      throw new ForgeError(
        'CONFLICT',
        `Decision packet ${id} already resolved.`,
        409,
      );
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE foundation_decision_packets SET status='resolved', chosen_option=?, resolved_by=?, resolved_at=? WHERE id=?",
      )
      .run(
        input.chosenOption.trim() || current.recommendedOption,
        input.resolvedBy.trim() || 'human',
        now,
        id,
      );
    return this.getOrThrow(id);
  }

  list(projectPath?: string): readonly SelfContainedDecisionPacket[] {
    this.sweepExpired();
    if (projectPath) {
      const rows = this.db
        .prepare(
          "SELECT * FROM foundation_decision_packets WHERE LOWER(REPLACE(project_path, '\\', '/')) = LOWER(REPLACE(?, '\\', '/')) ORDER BY created_at DESC LIMIT 100",
        )
        .all(projectPath) as Record<string, unknown>[];
      return rows.map(r => this.mapRow(r));
    }
    const rows = this.db
      .prepare(
        'SELECT * FROM foundation_decision_packets ORDER BY created_at DESC LIMIT 100',
      )
      .all() as Record<string, unknown>[];
    return rows.map(r => this.mapRow(r));
  }
}
