import type {DatabaseSync} from 'node:sqlite';

function ensureColumn(
  db: DatabaseSync,
  table: string,
  column: string,
  definition: string,
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function initOrchestrationSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS orch_runs (
      id                   TEXT PRIMARY KEY,
      session_id           TEXT,
      objective            TEXT NOT NULL,
      coordinator_bot_id   TEXT NOT NULL DEFAULT 'chief-supervisor',
      coordinator_handle   TEXT NOT NULL,
      consumer_generation  INTEGER NOT NULL DEFAULT 1,
      status               TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'completed', 'failed', 'paused')),
      created_at           TEXT NOT NULL,
      updated_at           TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orch_runs_session
      ON orch_runs(session_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS orch_chief_batches (
      post_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE REFERENCES orch_runs(id) ON DELETE CASCADE,
      phase TEXT NOT NULL CHECK(phase IN ('collecting','waiting','resuming','finished')),
      language TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orch_tasks (
      id                 TEXT PRIMARY KEY,
      run_id             TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      parent_task_id     TEXT,
      title              TEXT NOT NULL,
      spec               TEXT NOT NULL,
      status             TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'ready', 'dispatched', 'completed', 'failed', 'blocked')),
      deps_json          TEXT NOT NULL DEFAULT '[]',
      assigned_provider  TEXT,
      result_json        TEXT,
      created_at         TEXT NOT NULL,
      completed_at       TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_orch_tasks_run_status
      ON orch_tasks(run_id, status);

    CREATE TABLE IF NOT EXISTS orch_task_quality (
      task_id TEXT PRIMARY KEY REFERENCES orch_tasks(id) ON DELETE CASCADE,
      binding_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orch_quality_attempts (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES orch_tasks(id) ON DELETE CASCADE,
      dispatch_id TEXT NOT NULL UNIQUE REFERENCES orch_dispatches(id) ON DELETE CASCADE,
      decision TEXT NOT NULL,
      report_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orch_quality_attempts_task ON orch_quality_attempts(task_id);

    CREATE TABLE IF NOT EXISTS orch_quality_files (
      evidence_id TEXT NOT NULL REFERENCES orch_quality_attempts(id) ON DELETE CASCADE,
      file_index INTEGER NOT NULL,
      bytes BLOB NOT NULL,
      PRIMARY KEY (evidence_id, file_index)
    );

    CREATE TABLE IF NOT EXISTS orch_quality_decisions (
      evidence_id TEXT PRIMARY KEY REFERENCES orch_quality_attempts(id) ON DELETE CASCADE,
      decision_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orch_dispatches (
      id                    TEXT PRIMARY KEY,
      run_id                TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      task_id               TEXT NOT NULL REFERENCES orch_tasks(id) ON DELETE CASCADE,
      attempt_number        INTEGER NOT NULL DEFAULT 1,
      provider_key          TEXT NOT NULL,
      assignee_handle       TEXT NOT NULL,
      worktree_path         TEXT,
      capability_hash       TEXT,
      capability_revoked_at TEXT,
      status                TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'dispatched', 'completed', 'failed', 'circuit_broken')),
      failure_count         INTEGER NOT NULL DEFAULT 0,
      last_failure          TEXT,
      dispatched_at         TEXT,
      last_heartbeat_at     TEXT,
      completed_at          TEXT,
      created_at            TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orch_dispatches_task
      ON orch_dispatches(task_id, attempt_number DESC);
    CREATE INDEX IF NOT EXISTS idx_orch_dispatches_run_status
      ON orch_dispatches(run_id, status);

    CREATE TABLE IF NOT EXISTS orch_messages (
      sequence      INTEGER PRIMARY KEY AUTOINCREMENT,
      id            TEXT NOT NULL UNIQUE,
      run_id        TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      from_handle   TEXT NOT NULL,
      to_handle     TEXT NOT NULL,
      type          TEXT NOT NULL DEFAULT 'status'
        CHECK(type IN (
          'status', 'dispatch', 'worker_done', 'merge_ready',
          'escalation', 'handoff', 'decision_gate', 'question', 'heartbeat'
        )),
      priority      TEXT NOT NULL DEFAULT 'normal'
        CHECK(priority IN ('normal', 'high', 'urgent')),
      subject       TEXT NOT NULL,
      body          TEXT NOT NULL DEFAULT '',
      thread_id     TEXT,
      payload_json  TEXT,
      read          INTEGER NOT NULL DEFAULT 0,
      delivered_at  TEXT,
      created_at    TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orch_messages_inbox
      ON orch_messages(run_id, to_handle, read, sequence ASC);
    CREATE INDEX IF NOT EXISTS idx_orch_messages_thread
      ON orch_messages(thread_id, sequence ASC);

    CREATE TABLE IF NOT EXISTS orch_deliveries (
      id                   TEXT PRIMARY KEY,
      run_id               TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      consumer_generation  INTEGER NOT NULL,
      message_ids_json     TEXT NOT NULL,
      status               TEXT NOT NULL DEFAULT 'outstanding'
        CHECK(status IN ('outstanding', 'acknowledged', 'fenced')),
      created_at           TEXT NOT NULL,
      acknowledged_at      TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_orch_deliveries_one_outstanding
      ON orch_deliveries(run_id) WHERE status = 'outstanding';

    CREATE TABLE IF NOT EXISTS orch_questions (
      message_id              TEXT PRIMARY KEY,
      run_id                  TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      dispatch_id             TEXT NOT NULL REFERENCES orch_dispatches(id) ON DELETE CASCADE,
      asker_handle            TEXT NOT NULL,
      question                TEXT NOT NULL,
      options_json            TEXT NOT NULL DEFAULT '[]',
      status                  TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'answered', 'closed')),
      answer_message_id       TEXT,
      answer_body             TEXT,
      answered_by_generation  INTEGER,
      created_at              TEXT NOT NULL,
      answered_at             TEXT,
      closed_at               TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_orch_questions_run_status
      ON orch_questions(run_id, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS orch_mutation_receipts (
      caller_id     TEXT NOT NULL,
      request_id    TEXT NOT NULL,
      method        TEXT NOT NULL,
      payload_hash  TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at    TEXT NOT NULL,
      PRIMARY KEY (caller_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS orch_app_turns (
      app_thread_id  TEXT NOT NULL,
      turn_seq       INTEGER NOT NULL,
      role           TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
      provider_key   TEXT,
      bot_id         TEXT,
      dispatch_id    TEXT,
      post_id        TEXT,
      content        TEXT NOT NULL,
      summary        TEXT NOT NULL DEFAULT '',
      created_at     TEXT NOT NULL,
      PRIMARY KEY (app_thread_id, turn_seq)
    );

    CREATE INDEX IF NOT EXISTS idx_orch_app_turns_thread
      ON orch_app_turns(app_thread_id, turn_seq ASC);

    CREATE TABLE IF NOT EXISTS orch_provider_threads (
      app_thread_id        TEXT NOT NULL,
      provider_key         TEXT NOT NULL,
      native_session_id    TEXT,
      resume_cursor_json   TEXT,
      last_synced_turn_seq INTEGER NOT NULL DEFAULT 0,
      prompt_cache_ttl_ms  INTEGER NOT NULL DEFAULT 300000,
      last_active_at       TEXT NOT NULL,
      updated_at           TEXT NOT NULL,
      PRIMARY KEY (app_thread_id, provider_key)
    );

    CREATE TABLE IF NOT EXISTS orch_mail_wake_attempts (
      target_key  TEXT PRIMARY KEY,
      wake_id     TEXT NOT NULL,
      run_id      TEXT NOT NULL,
      started_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orch_domain_events (
      seq               INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id        TEXT,
      change_id         TEXT,
      task_code         TEXT,
      domain_tags_json  TEXT NOT NULL,
      event_kind        TEXT NOT NULL,
      summary           TEXT NOT NULL,
      commit_sha        TEXT,
      created_at        TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orch_domain_events_session_seq
      ON orch_domain_events(session_id, seq ASC);

    CREATE TABLE IF NOT EXISTS orch_bot_domain_cursors (
      bot_id         TEXT NOT NULL,
      session_id     TEXT NOT NULL,
      last_seen_seq  INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (bot_id, session_id)
    );

    CREATE TABLE IF NOT EXISTS orch_execution_groups (
      id              TEXT PRIMARY KEY,
      run_id          TEXT NOT NULL,
      workflow_id     TEXT,
      owner_bot_id    TEXT NOT NULL,
      thread_id       TEXT,
      worktree_path   TEXT,
      task_ids_json   TEXT NOT NULL,
      current_index   INTEGER NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'running', 'suspended', 'failed', 'completed')),
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_orch_execution_groups_run_status
      ON orch_execution_groups(run_id, status);
    CREATE INDEX IF NOT EXISTS idx_orch_execution_groups_thread
      ON orch_execution_groups(thread_id);
  `);

  ensureColumn(db, 'orch_execution_groups', 'baseline_commit_sha', 'TEXT');
  ensureColumn(db, 'orch_execution_groups', 'card_states_json', 'TEXT');

  ensureColumn(db, 'orch_dispatches', 'creator_dispatch_id', 'TEXT');
  ensureColumn(db, 'orch_dispatches', 'breaker_reset_at', 'TEXT');
  ensureColumn(db, 'orch_dispatches', 'retry_of_dispatch_id', 'TEXT');
  ensureColumn(db, 'orch_dispatches', 'progress_note', 'TEXT');
  ensureColumn(db, 'orch_dispatches', 'progress_updated_at', 'TEXT');
  ensureColumn(db, 'orch_dispatches', 'compact_receipt_json', 'TEXT');
  ensureColumn(db, 'orch_dispatches', 'execution_group_id', 'TEXT');
  ensureColumn(db, 'orch_dispatches', 'group_seq', 'INTEGER');
  ensureColumn(db, 'orch_dispatches', 'follow_up_of_dispatch_id', 'TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_orch_dispatches_exec_group
      ON orch_dispatches(execution_group_id, group_seq ASC);
  `);
  ensureColumn(db, 'orch_questions', 'taken_by', 'TEXT');
  ensureColumn(db, 'orch_questions', 'context_summary', 'TEXT');
  ensureColumn(db, 'orch_questions', 'recommended_default', 'TEXT');
  ensureColumn(
    db,
    'orch_questions',
    'escalation_kind',
    "TEXT NOT NULL DEFAULT 'question'",
  );
  ensureColumn(db, 'orch_questions', 'payload_json', 'TEXT');
  ensureColumn(db, 'orch_questions', 'linked_packet_id', 'TEXT');
  ensureColumn(db, 'orch_questions', 'linked_decision_id', 'TEXT');
  ensureColumn(db, 'orch_questions', 'linked_approval_id', 'TEXT');
}
