import {ForgeError} from '../../shared/errors.ts';
import {needsReviewerSignature} from '../../shared/session-journal-types.ts';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {ForgeStore} from '../persistence/database.ts';
import type {BenchmarkModelEvidence} from '../providers/benchmark-model-lock.ts';
import {
  buildJournalItemKey,
  type SessionJournalEntry,
  type SessionJournalEntryKind,
  type SessionJournalEntryStatus,
  type SessionTurnSnapshot,
  type TurnFailureReasonKind,
  type TurnState,
} from '../../shared/session-journal-types.ts';

type SqlRow = Record<string, unknown>;

const currentDecisionTurn = `NOT EXISTS (
  SELECT 1 FROM session_turns t WHERE t.turn_id=j.turn_id AND (
    t.session_id<>j.session_id OR t.channel_id<>j.channel_id OR t.attempt_id<>j.attempt_id OR
    t.state='failed' OR (t.state='interrupted' AND t.error_kind IS NOT 'runtime_restarted')
  )
)`;

export interface AppendJournalEntryInput {
  readonly entryId?: string;
  readonly sessionId: string;
  readonly channelId: string;
  readonly turnId: string;
  readonly attemptId: number;
  readonly kind: SessionJournalEntryKind;
  readonly itemKey: string;
  readonly status?: SessionJournalEntryStatus;
  readonly payload: Record<string, unknown>;
}

export interface UpsertJournalStreamItemInput {
  readonly sessionId: string;
  readonly channelId: string;
  readonly turnId: string;
  readonly attemptId: number;
  readonly kind: SessionJournalEntryKind;
  readonly itemKey: string;
  readonly status: SessionJournalEntryStatus;
  readonly payload: Record<string, unknown>;
}

export interface ListJournalTimelineOptions {
  readonly includeSuperseded?: boolean;
  readonly afterSeq?: number;
  readonly limit?: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function mapEntryRow(row: SqlRow): SessionJournalEntry {
  return {
    seq: Number(row.seq),
    entryId: String(row.entry_id),
    sessionId: String(row.session_id),
    channelId: String(row.channel_id),
    turnId: String(row.turn_id),
    attemptId: Number(row.attempt_id),
    kind: String(row.kind) as SessionJournalEntryKind,
    itemKey: String(row.item_key),
    status: String(row.status) as SessionJournalEntryStatus,
    payload: parsePayload(row.payload_json),
    supersededByAttemptId:
      row.superseded_by_attempt_id === null ||
      row.superseded_by_attempt_id === undefined
        ? null
        : Number(row.superseded_by_attempt_id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTurnRow(row: SqlRow): SessionTurnSnapshot {
  return {
    sessionId: String(row.session_id),
    channelId: String(row.channel_id),
    turnId: String(row.turn_id),
    sourcePostId: String(row.source_post_id),
    attemptId: Number(row.attempt_id),
    state: String(row.state) as TurnState,
    modelLabel: row.model_label ? String(row.model_label) : null,
    provider: row.provider ? String(row.provider) : null,
    startedAt: String(row.started_at),
    updatedAt: String(row.updated_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
    elapsedMs: Number(row.elapsed_ms ?? 0),
    errorReason: row.error_reason ? String(row.error_reason) : null,
    errorKind: row.error_kind
      ? (String(row.error_kind) as TurnFailureReasonKind)
      : null,
    activeToolCount: Number(row.active_tool_count ?? 0),
    activeToolName: row.active_tool_name ? String(row.active_tool_name) : null,
    waitingRunId: row.waiting_run_id ? String(row.waiting_run_id) : null,
    waitingChildrenCount: Number(row.waiting_children_count ?? 0),
    stepCount: Number(row.step_count ?? 0),
    errorCount: Number(row.error_count ?? 0),
  };
}

export class SessionJournalStore {
  private readonly store: ForgeStore;
  private readonly db: DatabaseSync;

  constructor(store: ForgeStore) {
    this.store = store;
    this.db = store.db;
    this.initSchema();
  }

  private migrateNativePromptKindIfNeeded(): void {
    const row = this.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'session_journal_entries'",
      )
      .get() as {sql?: string} | undefined;
    if (!row?.sql || row.sql.includes("'native_prompt'")) return;
    this.store.atomic(() => {
      this.db.exec(`
        CREATE TABLE session_journal_entries_next (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_id TEXT NOT NULL UNIQUE,
          session_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          turn_id TEXT NOT NULL,
          attempt_id INTEGER NOT NULL DEFAULT 1,
          kind TEXT NOT NULL CHECK(kind IN (
            'user_message','thinking','tool_call','assistant_text',
            'dispatch_notice','child_result','plan_snapshot','decision_prompt',
            'native_prompt','turn_error','turn_interrupted','turn_completed'
          )),
          item_key TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN (
            'streaming','running','completed','failed','interrupted','pending','resolved'
          )),
          payload_json TEXT NOT NULL,
          superseded_by_attempt_id INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(turn_id, attempt_id, item_key)
        );
        INSERT INTO session_journal_entries_next (
          seq, entry_id, session_id, channel_id, turn_id, attempt_id, kind,
          item_key, status, payload_json, superseded_by_attempt_id, created_at, updated_at
        )
        SELECT
          seq, entry_id, session_id, channel_id, turn_id, attempt_id, kind,
          item_key, status, payload_json, superseded_by_attempt_id, created_at, updated_at
        FROM session_journal_entries;
        DROP TABLE session_journal_entries;
        ALTER TABLE session_journal_entries_next RENAME TO session_journal_entries;
        CREATE INDEX IF NOT EXISTS idx_session_journal_timeline
          ON session_journal_entries(session_id, channel_id, seq ASC);
        CREATE INDEX IF NOT EXISTS idx_session_journal_turn
          ON session_journal_entries(turn_id, attempt_id, seq ASC);
      `);
    });
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_journal_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        entry_id TEXT NOT NULL UNIQUE,
        session_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        attempt_id INTEGER NOT NULL DEFAULT 1,
        kind TEXT NOT NULL CHECK(kind IN (
          'user_message','thinking','tool_call','assistant_text',
          'dispatch_notice','child_result','plan_snapshot','decision_prompt',
          'native_prompt','turn_error','turn_interrupted','turn_completed'
        )),
        item_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN (
          'streaming','running','completed','failed','interrupted','pending','resolved'
        )),
        payload_json TEXT NOT NULL,
        superseded_by_attempt_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(turn_id, attempt_id, item_key)
      );

      CREATE INDEX IF NOT EXISTS idx_session_journal_timeline
        ON session_journal_entries(session_id, channel_id, seq ASC);

      CREATE INDEX IF NOT EXISTS idx_session_journal_turn
        ON session_journal_entries(turn_id, attempt_id, seq ASC);

      CREATE TABLE IF NOT EXISTS session_turns (
        turn_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        source_post_id TEXT NOT NULL,
        attempt_id INTEGER NOT NULL DEFAULT 1,
        state TEXT NOT NULL CHECK(state IN (
          'idle','running','waiting_children','failed','interrupted','completed'
        )),
        model_label TEXT,
        provider TEXT,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        elapsed_ms INTEGER NOT NULL DEFAULT 0,
        error_reason TEXT,
        error_kind TEXT,
        active_tool_count INTEGER NOT NULL DEFAULT 0,
        active_tool_name TEXT,
        waiting_run_id TEXT,
        waiting_children_count INTEGER NOT NULL DEFAULT 0,
        step_count INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_session_turns_channel
        ON session_turns(session_id, channel_id, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_session_turns_source_post
        ON session_turns(source_post_id);
    `);
    this.migrateNativePromptKindIfNeeded();
    this.db.exec(`

      CREATE TABLE IF NOT EXISTS session_node_checks (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        task_id TEXT NOT NULL,
        proof TEXT NOT NULL,
        checked_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_node_checks_scope ON session_node_checks(scope,task_id,seq DESC);

      CREATE TABLE IF NOT EXISTS session_model_receipts (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        receipt_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_session_model_receipts_turn
        ON session_model_receipts(turn_id);

      UPDATE v4_master_sessions AS session
      SET updated_at = activity.latest
      FROM (SELECT session_id, MAX(updated_at) AS latest FROM session_turns GROUP BY session_id) AS activity
      WHERE session.id = activity.session_id AND session.updated_at < activity.latest;
    `);
  }

  appendEntry(input: AppendJournalEntryInput): SessionJournalEntry {
    const entryId = input.entryId ?? `je-${randomUUID().slice(0, 12)}`;
    const ts = nowIso();
    const status: SessionJournalEntryStatus = input.status ?? 'completed';
    const payloadJson = JSON.stringify(input.payload);
    this.db
      .prepare(
        `INSERT INTO session_journal_entries (
          entry_id, session_id, channel_id, turn_id, attempt_id,
          kind, item_key, status, payload_json, superseded_by_attempt_id,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        entryId,
        input.sessionId,
        input.channelId,
        input.turnId,
        input.attemptId,
        input.kind,
        input.itemKey,
        status,
        payloadJson,
        ts,
        ts,
      );
    const row = this.db
      .prepare('SELECT * FROM session_journal_entries WHERE entry_id = ?')
      .get(entryId) as SqlRow;
    return mapEntryRow(row);
  }

  upsertStreamItem(input: UpsertJournalStreamItemInput): SessionJournalEntry {
    return this.store.atomic(() => {
      const existing = this.db
        .prepare(
          `SELECT * FROM session_journal_entries
           WHERE turn_id = ? AND attempt_id = ? AND item_key = ?`,
        )
        .get(input.turnId, input.attemptId, input.itemKey) as
        SqlRow | undefined;
      const ts = nowIso();
      const payloadJson = JSON.stringify(input.payload);
      if (existing) {
        if (
          existing.kind === 'decision_prompt' &&
          existing.status === 'resolved'
        )
          return mapEntryRow(existing);
        this.db
          .prepare(
            `UPDATE session_journal_entries
             SET status = ?, payload_json = ?, updated_at = ?
             WHERE seq = ?`,
          )
          .run(input.status, payloadJson, ts, Number(existing.seq));
        const updated = this.db
          .prepare('SELECT * FROM session_journal_entries WHERE seq = ?')
          .get(Number(existing.seq)) as SqlRow;
        return mapEntryRow(updated);
      }
      return this.appendEntry({
        sessionId: input.sessionId,
        channelId: input.channelId,
        turnId: input.turnId,
        attemptId: input.attemptId,
        kind: input.kind,
        itemKey: input.itemKey,
        status: input.status,
        payload: input.payload,
      });
    });
  }

  closeDanglingAttemptItems(
    turnId: string,
    attemptId: number,
    endStatus: 'failed' | 'interrupted',
  ): number {
    const res = this.db
      .prepare(
        `UPDATE session_journal_entries
         SET status = ?, updated_at = ?
         WHERE turn_id = ? AND attempt_id = ? AND status IN ('running', 'streaming')`,
      )
      .run(endStatus, nowIso(), turnId, attemptId);
    return Number(res.changes ?? 0);
  }

  markAttemptSuperseded(
    turnId: string,
    failedAttemptId: number,
    nextAttemptId: number,
  ): number {
    return this.store.atomic(() => {
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE session_journal_entries
           SET status = CASE WHEN status IN ('running', 'streaming') THEN 'interrupted' ELSE status END,
               superseded_by_attempt_id = ?,
               updated_at = ?
           WHERE turn_id = ?
             AND attempt_id = ?
             AND superseded_by_attempt_id IS NULL
             AND kind <> 'user_message'`,
        )
        .run(nextAttemptId, ts, turnId, failedAttemptId);
      const changed = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM session_journal_entries
           WHERE turn_id = ? AND attempt_id = ? AND superseded_by_attempt_id = ?`,
        )
        .get(turnId, failedAttemptId, nextAttemptId) as {cnt?: number};
      return Number(changed?.cnt ?? 0);
    });
  }

  reconcileInterruptedOnStartup(
    reason = 'Process restarted before turn completed',
  ): {
    readonly reconciledTurns: readonly SessionTurnSnapshot[];
    readonly reconciledEntries: readonly SessionJournalEntry[];
    readonly closedDanglingCount: number;
  } {
    return this.store.atomic(() => {
      const ts = nowIso();
      const activeRows = this.db
        .prepare(
          `SELECT * FROM session_turns
           WHERE state IN ('running', 'waiting_children')
           ORDER BY started_at ASC, rowid ASC`,
        )
        .all() as SqlRow[];
      const reconciledTurns: SessionTurnSnapshot[] = [];
      const reconciledEntries: SessionJournalEntry[] = [];
      let closedDanglingCount = 0;

      for (const row of activeRows) {
        const turn = mapTurnRow(row);
        closedDanglingCount += this.closeDanglingAttemptItems(
          turn.turnId,
          turn.attemptId,
          'interrupted',
        );
        const startedMs = Date.parse(turn.startedAt);
        const elapsedMs = Number.isFinite(startedMs)
          ? Math.max(turn.elapsedMs, Math.max(0, Date.now() - startedMs))
          : turn.elapsedMs;
        const nextTurn = this.upsertTurn({
          ...turn,
          state: 'interrupted',
          updatedAt: ts,
          completedAt: ts,
          elapsedMs,
          errorReason: reason,
          errorKind: 'runtime_restarted',
          activeToolCount: 0,
          activeToolName: null,
          waitingRunId: null,
          waitingChildrenCount: 0,
          errorCount: turn.errorCount + 1,
        });
        const entry = this.upsertStreamItem({
          sessionId: turn.sessionId,
          channelId: turn.channelId,
          turnId: turn.turnId,
          attemptId: turn.attemptId,
          kind: 'turn_interrupted',
          itemKey: buildJournalItemKey(
            'turn_interrupted',
            turn.turnId,
            turn.attemptId,
          ),
          status: 'interrupted',
          payload: {
            reason,
            errorKind: 'runtime_restarted',
            retryable: true,
            elapsedMs,
          },
        });
        reconciledTurns.push(nextTurn);
        reconciledEntries.push(entry);
      }

      const orphanClosed = this.db
        .prepare(
          `UPDATE session_journal_entries
           SET status = 'interrupted', updated_at = ?
           WHERE status IN ('running', 'streaming')`,
        )
        .run(ts);
      closedDanglingCount += Number(orphanClosed.changes ?? 0);

      return {reconciledTurns, reconciledEntries, closedDanglingCount};
    });
  }

  listTimeline(
    sessionId: string,
    channelId?: string,
    options?: ListJournalTimelineOptions,
  ): SessionJournalEntry[] {
    const includeSuperseded = options?.includeSuperseded === true;
    const clauses = ['session_id = ?'];
    const params: (string | number)[] = [sessionId];
    if (channelId) {
      clauses.push('channel_id = ?');
      params.push(channelId);
    }
    if (!includeSuperseded) {
      clauses.push('superseded_by_attempt_id IS NULL');
    }
    if (options?.afterSeq !== undefined && Number.isFinite(options.afterSeq)) {
      clauses.push('seq > ?');
      params.push(options.afterSeq);
    }
    const limitClause =
      options?.limit && options.limit > 0
        ? ` LIMIT ${Math.floor(options.limit)}`
        : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM session_journal_entries
         WHERE ${clauses.join(' AND ')}
         ORDER BY seq ASC${limitClause}`,
      )
      .all(...params) as SqlRow[];
    return rows.map(mapEntryRow);
  }

  listTurnEntries(
    turnId: string,
    attemptId?: number,
    options?: {readonly includeSuperseded?: boolean},
  ): SessionJournalEntry[] {
    const includeSuperseded = options?.includeSuperseded !== false;
    const clauses = ['turn_id = ?'];
    const params: (string | number)[] = [turnId];
    if (attemptId !== undefined) {
      clauses.push('attempt_id = ?');
      params.push(attemptId);
    }
    if (!includeSuperseded) {
      clauses.push('superseded_by_attempt_id IS NULL');
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM session_journal_entries
         WHERE ${clauses.join(' AND ')}
         ORDER BY seq ASC`,
      )
      .all(...params) as SqlRow[];
    return rows.map(mapEntryRow);
  }

  findTurnIdByPostOrEntryId(
    sessionId: string,
    identifier: string,
  ): string | null {
    const turnRow = this.db
      .prepare(
        `SELECT turn_id FROM session_turns
         WHERE session_id = ? AND (turn_id = ? OR source_post_id = ?)
         LIMIT 1`,
      )
      .get(sessionId, identifier, identifier) as {turn_id?: string} | undefined;
    if (turnRow?.turn_id) return String(turnRow.turn_id);

    const entryRow = this.db
      .prepare(
        `SELECT turn_id FROM session_journal_entries
         WHERE session_id = ?
           AND (entry_id = ? OR json_extract(payload_json, '$.postId') = ?)
         ORDER BY seq DESC
         LIMIT 1`,
      )
      .get(sessionId, identifier, identifier) as {turn_id?: string} | undefined;
    return entryRow?.turn_id ? String(entryRow.turn_id) : null;
  }

  getLatestPlanSnapshot(
    sessionId: string,
    channelId?: string,
    options?: {readonly excludeTurnId?: string},
  ): SessionJournalEntry | null {
    const clauses = ['session_id = ?', "kind = 'plan_snapshot'"];
    const params: (string | number)[] = [sessionId];
    if (channelId) {
      clauses.push('channel_id = ?');
      params.push(channelId);
    }
    if (options?.excludeTurnId) {
      clauses.push('turn_id <> ?');
      params.push(options.excludeTurnId);
    }
    const rows = this.db
      .prepare(
        `SELECT *
         FROM session_journal_entries
         WHERE ${clauses.join(' AND ')}
         ORDER BY seq DESC
         LIMIT 16`,
      )
      .all(...params) as SqlRow[];
    for (const row of rows) {
      const entry = mapEntryRow(row);
      const hasPhases =
        Array.isArray(entry.payload.phases) && entry.payload.phases.length > 0;
      const hasItems =
        Array.isArray(entry.payload.items) && entry.payload.items.length > 0;
      if (hasPhases || hasItems) {
        return entry;
      }
    }
    return null;
  }

  listDistinctTurnPlanSnapshots(
    sessionId: string,
    channelId?: string,
    limit = 6,
  ): readonly SessionJournalEntry[] {
    const clauses = ['session_id = ?', "kind = 'plan_snapshot'"];
    const params: (string | number)[] = [sessionId];
    if (channelId) {
      clauses.push('channel_id = ?');
      params.push(channelId);
    }
    const rows = this.db
      .prepare(
        `SELECT *
         FROM session_journal_entries
         WHERE ${clauses.join(' AND ')}
         ORDER BY seq DESC
         LIMIT 64`,
      )
      .all(...params) as SqlRow[];
    const seenTurns = new Set<string>();
    const out: SessionJournalEntry[] = [];
    for (const row of rows) {
      const entry = mapEntryRow(row);
      if (seenTurns.has(entry.turnId)) continue;
      const hasPhases =
        Array.isArray(entry.payload.phases) && entry.payload.phases.length > 0;
      const hasItems =
        Array.isArray(entry.payload.items) && entry.payload.items.length > 0;
      if (!hasPhases && !hasItems) continue;
      seenTurns.add(entry.turnId);
      out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  getTurn(turnId: string): SessionTurnSnapshot | null {
    const row = this.db
      .prepare('SELECT * FROM session_turns WHERE turn_id = ?')
      .get(turnId) as SqlRow | undefined;
    return row ? mapTurnRow(row) : null;
  }

  getTurnBySourcePost(sourcePostId: string): SessionTurnSnapshot | null {
    const row = this.db
      .prepare(
        `SELECT * FROM session_turns
         WHERE source_post_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(sourcePostId) as SqlRow | undefined;
    return row ? mapTurnRow(row) : null;
  }

  listActiveTurns(sessionId?: string): SessionTurnSnapshot[] {
    const rows = sessionId
      ? (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE session_id = ?
               AND state IN ('running', 'waiting_children')
             ORDER BY updated_at DESC, rowid DESC`,
          )
          .all(sessionId) as SqlRow[])
      : (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE state IN ('running', 'waiting_children')
             ORDER BY updated_at DESC, rowid DESC`,
          )
          .all() as SqlRow[]);
    return rows.map(mapTurnRow);
  }

  getActiveTurn(
    sessionId: string,
    channelId?: string,
  ): SessionTurnSnapshot | null {
    const row = channelId
      ? (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE session_id = ? AND channel_id = ?
               AND state IN ('running', 'waiting_children')
             ORDER BY updated_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(sessionId, channelId) as SqlRow | undefined)
      : (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE session_id = ?
               AND state IN ('running', 'waiting_children')
             ORDER BY updated_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(sessionId) as SqlRow | undefined);
    return row ? mapTurnRow(row) : null;
  }

  getLatestTurn(
    sessionId: string,
    channelId?: string,
  ): SessionTurnSnapshot | null {
    const row = channelId
      ? (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE session_id = ? AND channel_id = ?
             ORDER BY updated_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(sessionId, channelId) as SqlRow | undefined)
      : (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE session_id = ?
             ORDER BY updated_at DESC, rowid DESC
             LIMIT 1`,
          )
          .get(sessionId) as SqlRow | undefined);
    return row ? mapTurnRow(row) : null;
  }

  listTurns(sessionId: string, channelId?: string): SessionTurnSnapshot[] {
    const rows = channelId
      ? (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE session_id = ? AND channel_id = ?
             ORDER BY started_at ASC, rowid ASC`,
          )
          .all(sessionId, channelId) as SqlRow[])
      : (this.db
          .prepare(
            `SELECT * FROM session_turns
             WHERE session_id = ?
             ORDER BY started_at ASC, rowid ASC`,
          )
          .all(sessionId) as SqlRow[]);
    return rows.map(mapTurnRow);
  }

  upsertTurn(snapshot: SessionTurnSnapshot): SessionTurnSnapshot {
    this.db
      .prepare(
        `INSERT INTO session_turns (
          turn_id, session_id, channel_id, source_post_id, attempt_id,
          state, model_label, provider, started_at, updated_at, completed_at,
          elapsed_ms, error_reason, error_kind, active_tool_count, active_tool_name,
          waiting_run_id, waiting_children_count, step_count, error_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(turn_id) DO UPDATE SET
          attempt_id = excluded.attempt_id,
          state = excluded.state,
          model_label = COALESCE(excluded.model_label, session_turns.model_label),
          provider = COALESCE(excluded.provider, session_turns.provider),
          started_at = COALESCE(session_turns.started_at, excluded.started_at),
          updated_at = excluded.updated_at,
          completed_at = excluded.completed_at,
          elapsed_ms = excluded.elapsed_ms,
          error_reason = excluded.error_reason,
          error_kind = excluded.error_kind,
          active_tool_count = excluded.active_tool_count,
          active_tool_name = excluded.active_tool_name,
          waiting_run_id = excluded.waiting_run_id,
          waiting_children_count = excluded.waiting_children_count,
          step_count = excluded.step_count,
          error_count = excluded.error_count`,
      )
      .run(
        snapshot.turnId,
        snapshot.sessionId,
        snapshot.channelId,
        snapshot.sourcePostId,
        snapshot.attemptId,
        snapshot.state,
        snapshot.modelLabel,
        snapshot.provider,
        snapshot.startedAt,
        snapshot.updatedAt,
        snapshot.completedAt,
        snapshot.elapsedMs,
        snapshot.errorReason,
        snapshot.errorKind,
        snapshot.activeToolCount,
        snapshot.activeToolName,
        snapshot.waitingRunId,
        snapshot.waitingChildrenCount,
        snapshot.stepCount,
        snapshot.errorCount,
      );
    if (
      snapshot.completedAt ||
      (snapshot.state === 'running' &&
        snapshot.stepCount === 0 &&
        !snapshot.activeToolCount)
    ) {
      this.db
        .prepare(
          'UPDATE v4_master_sessions SET updated_at = ? WHERE id = ? AND updated_at < ?',
        )
        .run(snapshot.updatedAt, snapshot.sessionId, snapshot.updatedAt);
    }
    return this.getTurn(snapshot.turnId)!;
  }

  getEntryById(entryId: string): SessionJournalEntry | null {
    const row = this.db
      .prepare('SELECT * FROM session_journal_entries WHERE entry_id = ?')
      .get(entryId) as SqlRow | undefined;
    return row ? mapEntryRow(row) : null;
  }

  pendingDecisions(
    sessionId: string,
    channelId: string,
  ): readonly SessionJournalEntry[] {
    return this.decisionEntries(sessionId, channelId);
  }

  pendingInWorkspace(): SessionJournalEntry[] {
    const rows = this.db
      .prepare(
        `SELECT j.* FROM session_journal_entries j
         WHERE j.kind='decision_prompt' AND j.status='pending'
         AND j.superseded_by_attempt_id IS NULL AND ${currentDecisionTurn}
         AND NOT EXISTS(SELECT 1 FROM v4_removed_conversations c WHERE c.session_id=j.session_id)
         AND EXISTS(SELECT 1 FROM v4_master_sessions s WHERE s.id=j.session_id)
         AND EXISTS(SELECT 1 FROM v4_collab_channels c
                    WHERE c.session_id=j.session_id AND c.id=j.channel_id)
         ORDER BY j.seq DESC`,
      )
      .all();
    return rows.map(mapEntryRow);
  }

  repairDecision(
    sessionId: string,
    channelId: string,
    workflowId: string,
    round: number,
  ): 'pending' | 'pause' | 'repair-once' | undefined {
    const [entry] = this.decisionEntries(sessionId, channelId, {
      workflowId,
      round,
    });
    if (!entry) return undefined;
    if (entry.status === 'pending') return 'pending';
    const {chosenOptionId, options} = entry.payload;
    if (
      entry.payload.decidedBy === 'user' &&
      (chosenOptionId === 'repair-once' || chosenOptionId === 'pause') &&
      Array.isArray(options) &&
      options.some(option => option?.id === chosenOptionId)
    )
      return chosenOptionId;
    return undefined;
  }

  private decisionEntries(
    sessionId: string,
    channelId: string,
    repair?: {workflowId: string; round: number},
  ): readonly SessionJournalEntry[] {
    const filter = repair
      ? `j.status IN ('pending','resolved')
         AND json_extract(j.payload_json,'$.workflowId')=?
         AND json_extract(j.payload_json,'$.repairRound')=?`
      : "j.status='pending'";
    const preservedPause = repair
      ? `OR (j.status='resolved' AND json_extract(j.payload_json,'$.decidedBy')='user'
           AND json_extract(j.payload_json,'$.chosenOptionId')='pause')`
      : '';
    return (
      this.db
        .prepare(
          `SELECT j.* FROM session_journal_entries j
      WHERE j.session_id=? AND j.channel_id=? AND j.kind='decision_prompt' AND ${filter}
      AND ((j.superseded_by_attempt_id IS NULL AND ${currentDecisionTurn}) ${preservedPause})
      ORDER BY j.seq DESC${repair ? ' LIMIT 1' : ''}`,
        )
        .all(
          sessionId,
          channelId,
          ...(repair ? [repair.workflowId, repair.round] : []),
        ) as SqlRow[]
    ).map(mapEntryRow);
  }

  retireVerifiedBlockers(sessionId?: string): SessionJournalEntry[] {
    const retired: SessionJournalEntry[] = [];
    const rows = this.db
      .prepare(
        `SELECT DISTINCT j.*, d.id AS verified_dispatch,b.workflow,b.grant_detail,
         json_extract(c.data_json,'$.code') AS task_code
       FROM session_journal_entries j
       JOIN chief_threads t ON t.session_id=j.session_id AND t.channel_id=j.channel_id
       JOIN (SELECT task,project,workflow,dispatch,card,fingerprint,grant_reason,
                    CASE WHEN json_valid(grant_detail) THEN grant_detail END grant_detail
             FROM orch_coding_budget WHERE failure='blocked' AND grant_reason IN ('replay','progress')) b
         ON b.task=t.orca_task_id AND b.project=t.repo_id
       JOIN orch_dispatches d ON d.retry_of_dispatch_id=b.dispatch AND d.task_id=b.task AND d.status='completed'
       JOIN chief_thread_events c ON c.thread_id=t.id AND c.kind='frozen-integration'
         AND c.created_at BETWEEN d.created_at AND d.completed_at AND json_extract(c.data_json,'$.workflowId')=b.workflow
         AND json_extract(c.data_json,'$.taskId')=b.card AND json_extract(c.data_json,'$.fingerprint')=b.fingerprint
         AND json_extract(c.data_json,'$.verification.exitCode')=0
       WHERE j.kind='decision_prompt' AND j.status='pending' AND j.superseded_by_attempt_id IS NULL
         AND (? IS NULL OR j.session_id=?)
         AND json_extract(b.grant_detail,'$.via')='trusted-window'
         AND j.created_at BETWEEN json_extract(c.data_json,'$.frozenAt') AND json_extract(b.grant_detail,'$.at')
         AND ((b.grant_reason='replay' AND json_extract(c.data_json,'$.tree')=json_extract(b.grant_detail,'$.tree')
           AND EXISTS(SELECT 1 FROM chief_thread_events e WHERE e.thread_id=t.id AND e.kind='worker-replay'
             AND e.id<c.id AND json_extract(e.data_json,'$.dispatchId')=d.id
             AND json_extract(e.data_json,'$.source.digest')=json_extract(b.grant_detail,'$.digest')))
           OR (b.grant_reason='progress' AND json_extract(b.grant_detail,'$.kind')='entry-link'
             AND json_extract(c.data_json,'$.entryLinkContinuation')=json_extract(b.grant_detail,'$.digest')))`,
      )
      .all(sessionId ?? null, sessionId ?? null);
    for (const row of rows) {
      const entry = mapEntryRow(row);
      const p = entry.payload;
      const question = String(p.question ?? '');
      const summary = String(p.summary ?? '');
      const codes = [
        ...question.matchAll(
          /(?:\btask\s*|任务\s*)(\d+(?:\.\d+)+)(?![\d.])/giu,
        ),
      ];
      if (
        codes.length !== 1 ||
        codes[0]?.[1] !== row.task_code ||
        (p.workflowId && p.workflowId !== row.workflow) ||
        'repairRound' in p ||
        p.chosenOptionId ||
        p.decidedBy ||
        !Array.isArray(p.options) ||
        p.options.some(
          o => o && typeof o === 'object' && needsReviewerSignature(o),
        )
      )
        continue;
      const grant = JSON.parse(String(row.grant_detail));
      if (
        grant.kind === 'entry-link'
          ? !grant.entry ||
            !summary.includes(grant.entry) ||
            !/入口|entry.point/iu.test(question)
          : p.workflowId !== row.workflow ||
            !grant.browserTest ||
            !summary.includes(grant.browserTest) ||
            !/playwright/iu.test(summary) ||
            !/依赖|dependenc/iu.test(question)
      )
        continue;
      const ts = nowIso();
      const result = this.db
        .prepare(
          `UPDATE session_journal_entries SET status='resolved',updated_at=?,payload_json=?
           WHERE entry_id=? AND status='pending' AND payload_json=? AND superseded_by_attempt_id IS NULL`,
        )
        .run(
          ts,
          JSON.stringify({
            ...p,
            supersededByDispatchId: row.verified_dispatch,
            resolvedAt: ts,
          }),
          entry.entryId,
          row.payload_json!,
        );
      if (result.changes) retired.push(this.getEntryById(entry.entryId)!);
    }
    return retired;
  }

  resolveDecisionEntry(
    sessionId: string,
    entryId: string,
    resolution: {
      readonly optionId?: string;
      readonly label?: string;
      readonly rationale?: string;
      readonly decidedBy?: 'user' | 'bot';
    },
  ): (SessionJournalEntry & {readonly alreadyResolved: boolean}) | null {
    return this.store.atomic(() => {
      const existing = this.getEntryById(entryId);
      if (
        !existing ||
        existing.sessionId !== sessionId ||
        existing.kind !== 'decision_prompt'
      ) {
        return null;
      }
      const options = Array.isArray(existing.payload.options)
        ? existing.payload.options
        : [];
      const selected = options.find(
        o =>
          o &&
          typeof o === 'object' &&
          resolution.optionId &&
          o.id === resolution.optionId,
      );
      const signed = selected && needsReviewerSignature(selected);
      const supplement =
        existing.status === 'resolved' &&
        signed &&
        !existing.payload.rationale &&
        existing.payload.chosenOptionId === resolution.optionId &&
        existing.payload.decidedBy === 'user' &&
        resolution.decidedBy === 'user' &&
        resolution.rationale?.trim();
      if (existing.status === 'resolved' && !supplement)
        return {...existing, alreadyResolved: true};
      if (
        existing.payload.repairRound &&
        (resolution.decidedBy === 'bot'
          ? resolution.optionId !== undefined
          : !selected || !['repair-once', 'pause'].includes(selected.id))
      )
        throw new ForgeError(
          'VALIDATION_ERROR',
          '请本人从原修订卡选择处理方式。',
          400,
        );
      if (
        options.some(
          o => o && typeof o === 'object' && needsReviewerSignature(o),
        ) &&
        !selected
      )
        throw new ForgeError('VALIDATION_ERROR', '请选择有效的审阅选项。', 400);
      if (
        signed &&
        (resolution.decidedBy !== 'user' ||
          !resolution.rationale?.trim() ||
          resolution.rationale.length > 120 ||
          /[\r\n]/.test(resolution.rationale))
      ) {
        throw new ForgeError('VALIDATION_ERROR', '请填写本次审阅署名。', 400);
      }
      let resolvedLabel =
        (typeof selected?.label === 'string' ? selected.label.trim() : '') ||
        resolution.label?.trim() ||
        '';
      if (!resolvedLabel && resolution.optionId) {
        const rawOptions = Array.isArray(existing.payload['options'])
          ? existing.payload['options']
          : [];
        for (const opt of rawOptions) {
          if (typeof opt === 'string') {
            if (opt === resolution.optionId) {
              resolvedLabel = opt;
              break;
            }
          } else if (opt && typeof opt === 'object') {
            const rec = opt as Record<string, unknown>;
            const id =
              typeof rec['id'] === 'string'
                ? rec['id']
                : typeof rec['optionId'] === 'string'
                  ? rec['optionId']
                  : '';
            if (id === resolution.optionId) {
              const lbl =
                typeof rec['label'] === 'string'
                  ? rec['label']
                  : typeof rec['title'] === 'string'
                    ? rec['title']
                    : '';
              if (lbl.trim()) {
                resolvedLabel = lbl.trim();
                break;
              }
            }
          }
        }
        if (!resolvedLabel) {
          resolvedLabel = resolution.optionId;
        }
      }
      if (!resolvedLabel) {
        return null;
      }
      const ts = nowIso();
      const nextPayload: Record<string, unknown> = {
        ...existing.payload,
        chosenOptionId:
          resolution.optionId ?? existing.payload['chosenOptionId'],
        chosenLabel: resolvedLabel,
        rationale: resolution.rationale ?? existing.payload['rationale'],
        decidedBy: resolution.decidedBy ?? 'user',
        resolvedAt: supplement ? existing.payload.resolvedAt : ts,
        ...(signed
          ? {reviewerSignature: resolution.rationale?.trim(), signedAt: ts}
          : {}),
      };
      this.db
        .prepare(
          `UPDATE session_journal_entries
           SET status = 'resolved', payload_json = ?, updated_at = ?
           WHERE entry_id = ?`,
        )
        .run(JSON.stringify(nextPayload), ts, entryId);
      const updated = this.getEntryById(entryId);
      return updated ? {...updated, alreadyResolved: false} : null;
    });
  }

  deleteEntriesForTurns(sessionId: string, turnIds: readonly string[]): number {
    if (turnIds.length === 0) return 0;
    let removed = 0;
    this.store.atomic(() => {
      for (const turnId of turnIds) {
        const res = this.db
          .prepare(
            `DELETE FROM session_journal_entries
             WHERE session_id = ? AND turn_id = ?`,
          )
          .run(sessionId, turnId);
        removed += Number(res.changes);
        this.db
          .prepare(
            'DELETE FROM session_turns WHERE session_id = ? AND turn_id = ?',
          )
          .run(sessionId, turnId);
      }
    });
    return removed;
  }

  attestModelReceipt(receipt: BenchmarkModelEvidence): void {
    if (!receipt.chiefSource || !receipt.receiptId) {
      throw new Error('Model receipt is missing source turn metadata.');
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_model_receipts (id, turn_id, receipt_json, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(
        receipt.receiptId,
        receipt.chiefSource.postId,
        JSON.stringify(receipt),
        nowIso(),
      );
  }
}
