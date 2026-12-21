import type {DatabaseSync} from 'node:sqlite';

export function initChiefThreadSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chief_threads (
      id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES v4_master_sessions(id), repo_id TEXT NOT NULL,
      source_session_id TEXT NOT NULL DEFAULT '',source_post_id TEXT NOT NULL DEFAULT '',channel_id TEXT NOT NULL DEFAULT '',
      bot_id TEXT NOT NULL,title TEXT NOT NULL,goal TEXT NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,priority TEXT NOT NULL DEFAULT 'medium',
      branch TEXT NOT NULL DEFAULT '',worktree_path TEXT NOT NULL DEFAULT '',terminal_id TEXT,
      scope_json TEXT NOT NULL,base_commit TEXT,operation TEXT,error TEXT,updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS v4_removed_threads (
      thread_id TEXT PRIMARY KEY REFERENCES chief_threads(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS v4_thread_user_meta (
      thread_id TEXT PRIMARY KEY,
      pinned INTEGER,
      unread INTEGER,
      completed INTEGER,
      custom_title TEXT,
      section TEXT,
      parent_thread_id TEXT,
      forked_from_thread_id TEXT,
      archived INTEGER,
      keep_awake INTEGER,
      pr_json TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE VIEW IF NOT EXISTS v4_visible_chief_threads AS
      SELECT t.* FROM chief_threads t WHERE NOT EXISTS (
        SELECT 1 FROM v4_removed_threads r WHERE r.thread_id=t.id
      );
    CREATE TABLE IF NOT EXISTS chief_thread_events (
      id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES chief_threads(id),
      kind TEXT NOT NULL, data_json TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chief_thread_events_by_kind
      ON chief_thread_events(thread_id, kind, id);
    CREATE INDEX IF NOT EXISTS chief_thread_events_by_time
      ON chief_thread_events(thread_id, id);
  `);
  const columns = new Set(
    db
      .prepare('PRAGMA table_info(chief_threads)')
      .all()
      .map(row => row.name),
  );
  for (const column of ['source_session_id', 'source_post_id', 'channel_id']) {
    if (!columns.has(column))
      db.exec(
        `ALTER TABLE chief_threads ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`,
      );
  }
  if (!columns.has('priority'))
    db.exec(
      "ALTER TABLE chief_threads ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium'",
    );
  for (const [col, def] of [
    ['thread_kind', "TEXT NOT NULL DEFAULT 'engineering'"],
    ['slot', "TEXT NOT NULL DEFAULT ''"],
    ['parent_thread_id', 'TEXT'],
    ['model_label', "TEXT NOT NULL DEFAULT ''"],
    ['last_summary', "TEXT NOT NULL DEFAULT ''"],
    ['active_tool', 'TEXT'],
    ['created_at', "TEXT NOT NULL DEFAULT ''"],
    ['provider_session_id', 'TEXT'],
    ['transcript_path', 'TEXT'],
    ['archived_transcript_path', 'TEXT'],
    ['synced_turn_cursor', 'INTEGER NOT NULL DEFAULT 0'],
    ['context_window_tokens', 'INTEGER'],
    ['dispatch_id', 'TEXT'],
    ['orca_task_id', 'TEXT'],
  ] as const) {
    if (!columns.has(col)) {
      db.exec(`ALTER TABLE chief_threads ADD COLUMN ${col} ${def}`);
    }
  }
}
