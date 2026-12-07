import {createHash, randomUUID} from 'node:crypto';
import {basename} from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import type {
  FoundationSignal,
  SignalEntryMode,
  SignalSeverity,
  SignalSource,
  SignalStatus,
} from '../../shared/foundation-signals.ts';
import {ForgeError} from '../../shared/errors.ts';

export interface IngestSignalInput {
  readonly source: SignalSource;
  readonly projectPath: string;
  readonly projectName?: string;
  readonly severity?: SignalSeverity;
  readonly entryMode?: SignalEntryMode;
  readonly title: string;
  readonly payload?: Readonly<Record<string, unknown>>;
  readonly dedupeKey?: string;
}

function defaultEntryMode(source: SignalSource): SignalEntryMode {
  if (source === 'human_chat') return 'interactive';
  return 'workstream';
}

function computeDedupeKey(input: IngestSignalInput): string {
  if (input.dedupeKey?.trim()) return input.dedupeKey.trim();
  const normalizedProject =
    process.platform === 'win32'
      ? input.projectPath.replace(/\\/g, '/').toLowerCase()
      : input.projectPath.replace(/\\/g, '/');
  return createHash('sha256')
    .update(
      `${input.source}|${normalizedProject}|${input.title.trim().toLowerCase()}`,
    )
    .digest('hex')
    .slice(0, 24);
}

export class SignalIntakeService {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS foundation_signals (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        project_path TEXT NOT NULL,
        project_name TEXT NOT NULL,
        severity TEXT NOT NULL,
        entry_mode TEXT NOT NULL,
        title TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        occurrences INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'queued',
        claimed_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_foundation_signals_dedupe
        ON foundation_signals (dedupe_key, status);
      CREATE INDEX IF NOT EXISTS idx_foundation_signals_project
        ON foundation_signals (project_path, status, updated_at DESC);
    `);
  }

  private mapRow(row: Record<string, unknown>): FoundationSignal {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(row.payload_json ?? '{}')) as Record<
        string,
        unknown
      >;
    } catch {
      payload = {};
    }
    return {
      id: String(row.id),
      source: String(row.source) as SignalSource,
      projectPath: String(row.project_path),
      projectName: String(row.project_name),
      severity: String(row.severity) as SignalSeverity,
      entryMode: String(row.entry_mode) as SignalEntryMode,
      title: String(row.title),
      payload,
      dedupeKey: String(row.dedupe_key),
      occurrences: Number(row.occurrences ?? 1),
      status: String(row.status) as SignalStatus,
      claimedBy: row.claimed_by ? String(row.claimed_by) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  ingest(input: IngestSignalInput): {
    readonly signal: FoundationSignal;
    readonly deduplicated: boolean;
  } {
    const title = input.title.trim();
    if (!title) {
      throw new ForgeError('VALIDATION_ERROR', 'Signal title is required.');
    }
    const projectPath = input.projectPath.trim();
    const projectName =
      input.projectName?.trim() || basename(projectPath) || 'workspace';
    const dedupeKey = computeDedupeKey(input);
    const now = new Date().toISOString();

    const existing = this.db
      .prepare(
        "SELECT * FROM foundation_signals WHERE dedupe_key=? AND status IN ('queued','claimed') ORDER BY updated_at DESC LIMIT 1",
      )
      .get(dedupeKey) as Record<string, unknown> | undefined;

    if (existing) {
      const nextOccurrences = Number(existing.occurrences ?? 1) + 1;
      const mergedPayload = {
        ...(JSON.parse(String(existing.payload_json ?? '{}')) as Record<
          string,
          unknown
        >),
        ...(input.payload ?? {}),
        lastSeenAt: now,
      };
      this.db
        .prepare(
          'UPDATE foundation_signals SET occurrences=?, payload_json=?, updated_at=? WHERE id=?',
        )
        .run(
          nextOccurrences,
          JSON.stringify(mergedPayload),
          now,
          String(existing.id),
        );
      return {
        signal: this.getOrThrow(String(existing.id)),
        deduplicated: true,
      };
    }

    const id = `SIG-${randomUUID().slice(0, 8)}`;
    const severity = input.severity ?? 'medium';
    const entryMode = input.entryMode ?? defaultEntryMode(input.source);
    this.db
      .prepare(
        `INSERT INTO foundation_signals (
          id, source, project_path, project_name, severity, entry_mode,
          title, payload_json, dedupe_key, occurrences, status, claimed_by,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'queued', NULL, ?, ?)`,
      )
      .run(
        id,
        input.source,
        projectPath,
        projectName,
        severity,
        entryMode,
        title,
        JSON.stringify(input.payload ?? {}),
        dedupeKey,
        now,
        now,
      );
    return {
      signal: this.getOrThrow(id),
      deduplicated: false,
    };
  }

  getOrThrow(id: string): FoundationSignal {
    const row = this.db
      .prepare('SELECT * FROM foundation_signals WHERE id=?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) {
      throw new ForgeError('NOT_FOUND', `Signal not found: ${id}`, 404);
    }
    return this.mapRow(row);
  }

  claim(id: string, claimedBy: string): FoundationSignal {
    const current = this.getOrThrow(id);
    if (current.status !== 'queued') {
      throw new ForgeError(
        'CONFLICT',
        `Signal ${id} is already ${current.status}.`,
        409,
      );
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE foundation_signals SET status='claimed', claimed_by=?, updated_at=? WHERE id=?",
      )
      .run(claimedBy.trim() || 'chief-supervisor', now, id);
    return this.getOrThrow(id);
  }

  setStatus(
    id: string,
    status: 'resolved' | 'dismissed',
    note?: string,
  ): FoundationSignal {
    const current = this.getOrThrow(id);
    const now = new Date().toISOString();
    const payload = note?.trim()
      ? {...current.payload, resolutionNote: note.trim()}
      : current.payload;
    this.db
      .prepare(
        'UPDATE foundation_signals SET status=?, payload_json=?, updated_at=? WHERE id=?',
      )
      .run(status, JSON.stringify(payload), now, id);
    return this.getOrThrow(id);
  }

  list(filter?: {
    readonly projectPath?: string;
    readonly status?: SignalStatus;
    readonly entryMode?: SignalEntryMode;
    readonly limit?: number;
  }): readonly FoundationSignal[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (filter?.projectPath) {
      clauses.push(
        "LOWER(REPLACE(project_path, '\\', '/')) = LOWER(REPLACE(?, '\\', '/'))",
      );
      params.push(filter.projectPath);
    }
    if (filter?.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter?.entryMode) {
      clauses.push('entry_mode = ?');
      params.push(filter.entryMode);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(200, Math.max(1, filter?.limit ?? 50));
    const rows = this.db
      .prepare(
        `SELECT * FROM foundation_signals ${where} ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map(r => this.mapRow(r));
  }
}
