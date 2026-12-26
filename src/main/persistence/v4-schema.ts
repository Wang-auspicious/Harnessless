import {initChiefThreadSchema} from './chief-thread-schema.ts';
/**
 * Incremental SQLite schema for SDLC-Studio v4 Master Agent Orchestration,
 * Raft Consensus Log, Board <-> Spec IR Workspace Docs, Artifact Pins,
 * Task Decomposition Plans, Turn-level git write-tree Diff Snapshots,
 * Claude Ship Reviews, Cross-Agent Collab Feed, and Hosted App Cards.
 */

import type {DatabaseSync} from 'node:sqlite';
import {initOrchestrationSchema} from '../orchestration/schema.ts';
import {isDemoWorkspacePath} from './workspace-path.ts';
import {initWorkspaceSuiteSchema} from './workspace-suite-schema.ts';

export function initV4Schema(db: DatabaseSync): void {
  if (
    !db
      .prepare('PRAGMA table_info(repositories)')
      .all()
      .some(column => column.name === 'verify_command_revision')
  ) {
    db.exec(
      'ALTER TABLE repositories ADD COLUMN verify_command_revision INTEGER NOT NULL DEFAULT 0',
    );
  }
  migrateCommandApprovals(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS v4_removed_conversations (
      session_id TEXT PRIMARY KEY REFERENCES v4_master_sessions(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS v4_new_project_requests (
      request_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      folder_name TEXT NOT NULL,
      mode TEXT NOT NULL,
      language TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS v4_master_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      title_customized INTEGER NOT NULL DEFAULT 0,
      mode TEXT NOT NULL CHECK(mode IN ('solo','team')),
      execution_mode TEXT NOT NULL CHECK(execution_mode IN ('auto','live','local')),
      permission_mode TEXT NOT NULL DEFAULT 'full-access' CHECK(permission_mode IN ('ask','accept-edits','auto','full-access')),
      workspace_path TEXT NOT NULL,
      session_kind TEXT NOT NULL DEFAULT 'workspace' CHECK(session_kind IN ('workspace','demo','benchmark')),
      hub_id TEXT NOT NULL,
      repo_id TEXT NOT NULL,
      stage TEXT NOT NULL CHECK(stage IN ('intent','spec','tasks','executing','review','delivered')),
      term INTEGER NOT NULL DEFAULT 1,
      cr_passed INTEGER NOT NULL DEFAULT 0,
      active_plan_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_sessions_updated
      ON v4_master_sessions(updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_consensus_log_entries (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      term INTEGER NOT NULL,
      log_seq INTEGER NOT NULL,
      author_principal_id TEXT NOT NULL,
      author_kind TEXT NOT NULL CHECK(author_kind IN ('human','master_agent','team_agent','critic_agent')),
      entry_type TEXT NOT NULL CHECK(entry_type IN ('intent','found','asked','advised','kano','ahp','ruling','dissent','commit')),
      spec_anchor_id TEXT,
      payload_json TEXT NOT NULL,
      commit_state TEXT NOT NULL DEFAULT 'proposed' CHECK(commit_state IN ('proposed','committed','superseded')),
      created_at TEXT NOT NULL,
      UNIQUE(session_id, term, log_seq)
    );

    CREATE INDEX IF NOT EXISTS idx_v4_consensus_session
      ON v4_consensus_log_entries(session_id, term ASC, log_seq ASC);

    CREATE TABLE IF NOT EXISTS v4_workspace_docs (
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('board_scene','spec_ir','quantization','rulings_ledger')),
      revision INTEGER NOT NULL DEFAULT 1,
      content_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(session_id, kind)
    );

    CREATE TABLE IF NOT EXISTS v4_workspace_comments (
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      scope_key TEXT NOT NULL,
      path TEXT NOT NULL,
      id TEXT NOT NULL,
      start_line INTEGER NOT NULL CHECK (start_line > 0),
      end_line INTEGER NOT NULL CHECK (end_line >= start_line),
      quote TEXT NOT NULL,
      body TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (session_id, scope_key, path, id)
    );

    CREATE TABLE IF NOT EXISTS v4_artifact_pins (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      surface_type TEXT NOT NULL CHECK(surface_type IN ('board','spec_ir','code_diff','html_verify')),
      anchor_json TEXT NOT NULL,
      spec_node_id TEXT,
      pin_number INTEGER NOT NULL,
      prompt_text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting_on_agent' CHECK(status IN ('waiting_on_agent','waiting_on_human','resolved')),
      reply_text TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_v4_pins_session
      ON v4_artifact_pins(session_id, pin_number ASC);

    CREATE TABLE IF NOT EXISTS v4_task_plans (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      spec_revision INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','approved','running','completed','failed')),
      tasks_json TEXT NOT NULL,
      verified_candidate_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_plans_session
      ON v4_task_plans(session_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_turn_diff_snapshots (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL,
      kernel_id TEXT NOT NULL,
      before_tree_sha TEXT NOT NULL,
      after_tree_sha TEXT NOT NULL,
      files_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_diffs_session
      ON v4_turn_diff_snapshots(session_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS v4_ship_reviews (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL,
      candidate_fingerprint TEXT,
      review_depth TEXT NOT NULL CHECK(review_depth IN ('fast','standard','deep')),
      reviewer_kernel TEXT NOT NULL,
      coder_kernels_json TEXT NOT NULL,
      anti_self_approval_passed INTEGER NOT NULL,
      findings_json TEXT NOT NULL,
      steward_fixes_json TEXT NOT NULL,
      policy_mode TEXT NOT NULL CHECK(policy_mode IN ('shadow','enforced')),
      would_approve INTEGER NOT NULL,
      answer_html TEXT NOT NULL,
      verdict TEXT NOT NULL DEFAULT 'pending' CHECK(verdict IN ('pending','passed','rejected')),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_ship_session
      ON v4_ship_reviews(session_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS v4_collab_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      from_kernel TEXT NOT NULL,
      to_kernel TEXT NOT NULL,
      kind TEXT NOT NULL,
      task_id TEXT,
      audience_scope TEXT NOT NULL DEFAULT 'world',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_collab_session
      ON v4_collab_messages(session_id, seq ASC);

    CREATE TABLE IF NOT EXISTS v4_hosted_apps (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      version_tag TEXT NOT NULL,
      workspace_path TEXT NOT NULL,
      entry_command TEXT NOT NULL,
      url_or_port TEXT,
      status TEXT NOT NULL CHECK(status IN ('stopped','starting','running','crashed')),
      commit_sha TEXT,
      nps_score REAL,
      csat_score REAL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_settings_kv (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_model_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_keys_json TEXT NOT NULL,
      models_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 100,
      health_status TEXT NOT NULL DEFAULT 'untested',
      last_error TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_routing_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      strategy TEXT NOT NULL CHECK(strategy IN ('order','rotate','context-tiered')),
      targets_json TEXT NOT NULL,
      failover_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_model_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      bindings_json TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_agent_roster (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      handle TEXT NOT NULL,
      role_key TEXT NOT NULL,
      avatar_key TEXT NOT NULL,
      accent_color TEXT NOT NULL,
      binding_kind TEXT NOT NULL CHECK(binding_kind IN ('provider_model','routing_group','cli_harness')),
      provider_id TEXT,
      model_id TEXT,
      routing_group_id TEXT,
      harness_id TEXT,
      system_prompt TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_connectors (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      display_name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      config_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'disconnected',
      last_sync_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_collab_channels (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, slug)
    );

    CREATE TABLE IF NOT EXISTS v4_collab_posts (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      parent_post_id TEXT,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      author_kind TEXT NOT NULL CHECK(author_kind IN ('human','agent')),
      author_avatar TEXT NOT NULL,
      author_color TEXT NOT NULL,
      model_label TEXT NOT NULL,
      content TEXT NOT NULL,
      attachments_json TEXT NOT NULL,
      mentions_json TEXT NOT NULL,
      reactions_json TEXT NOT NULL,
      thread_status TEXT NOT NULL DEFAULT 'open' CHECK(thread_status IN ('open','resolved')),
      resolved_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_collab_posts_session
      ON v4_collab_posts(session_id, channel_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS v4_rewind_markers (
      marker_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      post_id TEXT NOT NULL REFERENCES v4_collab_posts(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK (state IN ('rewound','restored')),
      UNIQUE(session_id, channel_id)
    );
    CREATE TABLE IF NOT EXISTS v4_rewind_segments (
      marker_id TEXT NOT NULL REFERENCES v4_rewind_markers(marker_id) ON DELETE CASCADE,
      post_id TEXT NOT NULL REFERENCES v4_collab_posts(id) ON DELETE CASCADE,
      PRIMARY KEY(marker_id, post_id)
    );
    CREATE TRIGGER IF NOT EXISTS retire_rewind_on_send AFTER INSERT ON v4_collab_posts BEGIN
      DELETE FROM v4_rewind_markers WHERE session_id=NEW.session_id AND channel_id=NEW.channel_id;
    END;
    CREATE TABLE IF NOT EXISTS v4_rewound_posts (
      post_id TEXT PRIMARY KEY REFERENCES v4_collab_posts(id) ON DELETE CASCADE
    );
    CREATE VIEW IF NOT EXISTS v4_visible_channel_posts AS
      SELECT p.rowid AS rowid, p.* FROM v4_collab_posts p
      WHERE NOT EXISTS (SELECT 1 FROM v4_rewound_posts r WHERE r.post_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM v4_rewound_posts r WHERE r.post_id=p.parent_post_id);
    CREATE TABLE IF NOT EXISTS v4_conversation_forks (
      session_id TEXT PRIMARY KEY REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      source_session_id TEXT NOT NULL,
      source_channel_id TEXT NOT NULL,
      source_post_id TEXT NOT NULL,
      request_id TEXT,
      UNIQUE(source_session_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS v4_post_run_options (
      post_id TEXT PRIMARY KEY REFERENCES v4_collab_posts(id) ON DELETE CASCADE,
      options_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS v4_thread_hidden_events (
      thread_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      PRIMARY KEY(thread_id,event_id)
    );

    CREATE TABLE IF NOT EXISTS v4_collab_post_requests (
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      post_id TEXT NOT NULL UNIQUE REFERENCES v4_collab_posts(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('running', 'completed', 'interrupted')),
      triggered_command TEXT,
      spawned_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (session_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS v4_collab_unread_queue (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      post_id TEXT NOT NULL,
      target_agent_id TEXT NOT NULL,
      target_agent_name TEXT NOT NULL,
      from_author TEXT NOT NULL,
      summary TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','done')),
      created_at TEXT NOT NULL,
      processed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_v4_unread_session
      ON v4_collab_unread_queue(session_id, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS v4_scheduled_triggers (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      channel_id TEXT NOT NULL,
      target_agent_id TEXT NOT NULL,
      target_agent_name TEXT NOT NULL,
      interval_label TEXT NOT NULL,
      prompt_text TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      run_count INTEGER NOT NULL DEFAULT 0,
      last_run_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_collab_docs (
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      doc_kind TEXT NOT NULL,
      title TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      blocks_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(session_id, doc_kind)
    );

    CREATE TABLE IF NOT EXISTS v4_collab_doc_revisions (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      doc_kind TEXT NOT NULL,
      revision INTEGER NOT NULL,
      block_id TEXT NOT NULL,
      block_title TEXT NOT NULL,
      before_markdown TEXT NOT NULL,
      after_markdown TEXT NOT NULL,
      diff_summary TEXT NOT NULL,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      author_kind TEXT NOT NULL CHECK(author_kind IN ('human','agent')),
      author_color TEXT NOT NULL,
      model_label TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_doc_revisions_session
      ON v4_collab_doc_revisions(session_id, revision DESC);

    CREATE TABLE IF NOT EXISTS v4_change_packets (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      origin_mode TEXT NOT NULL CHECK(origin_mode IN ('greenfield','brownfield')),
      tier TEXT NOT NULL CHECK(tier IN ('T0','T1','T2','T3')),
      stage TEXT NOT NULL CHECK(stage IN ('intake','framed','prd_review','spec_frozen','handoff')),
      title TEXT NOT NULL,
      raw_intent TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      grounding_snapshot_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_change_packets_session
      ON v4_change_packets(session_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_decision_items (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      packet_id TEXT NOT NULL,
      question TEXT NOT NULL,
      options_json TEXT NOT NULL,
      recommended_option_id TEXT NOT NULL,
      reversibility TEXT NOT NULL CHECK(reversibility IN ('one_way_door','two_way_door')),
      status TEXT NOT NULL CHECK(status IN ('open','decided','deferred')),
      chosen_option_id TEXT,
      rationale TEXT,
      doc_anchor TEXT,
      source_post_id TEXT,
      choice_key TEXT,
      decided_by TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_decision_items_packet
      ON v4_decision_items(session_id, packet_id, status);

    CREATE TABLE IF NOT EXISTS v4_command_audit (
      execution_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      command_id TEXT NOT NULL,
      domain TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      actor_kind TEXT NOT NULL CHECK(actor_kind IN ('human','agent','system')),
      thread_id TEXT,
      risk_tier TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('executed','pending_approval','rejected','replayed')),
      idempotency_key TEXT,
      target_lock_key TEXT NOT NULL,
      expected_revision INTEGER,
      result_revision INTEGER,
      input_hash TEXT NOT NULL,
      input_json TEXT NOT NULL,
      output_json TEXT,
      inverse_json TEXT,
      error_code TEXT,
      error_message TEXT,
      undone_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_v4_cmd_audit_idem
      ON v4_command_audit(session_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL AND status = 'executed';

    CREATE INDEX IF NOT EXISTS idx_v4_cmd_audit_session
      ON v4_command_audit(session_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS v4_command_approvals (
      approval_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      command_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      thread_id TEXT,
      post_id TEXT,
      target_lock_key TEXT NOT NULL,
      expected_revision INTEGER NOT NULL,
      payload_hash TEXT NOT NULL,
      input_json TEXT NOT NULL,
      summary TEXT NOT NULL,
      risk_tier TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','expired','stale')),
      decided_by TEXT,
      decision_note TEXT,
      executed_execution_id TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      source_post_id TEXT,
      request_key TEXT,
      response_kind TEXT,
      expires_at TEXT,
      worker_dispatch_id TEXT,
      worker_scope INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_v4_cmd_approvals_session
      ON v4_command_approvals(session_id, status, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_v4_cmd_approval_request
      ON v4_command_approvals(session_id, request_key) WHERE request_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_v4_cmd_approval_deadline
      ON v4_command_approvals(expires_at) WHERE status='pending' AND expires_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS v4_blackboard_entries (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK(scope IN ('decision_ledger','module_contract','thread_local')),
      thread_id TEXT,
      thread_key TEXT NOT NULL DEFAULT '',
      entry_key TEXT NOT NULL,
      entry_value TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(session_id, scope, thread_key, entry_key)
    );

    CREATE INDEX IF NOT EXISTS idx_v4_blackboard_session
      ON v4_blackboard_entries(session_id, scope, updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_scoped_edit_receipts (
      thread_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
      recipe_version INTEGER NOT NULL,
      receipt_json TEXT NOT NULL,
      artifact_json TEXT,
      created_at TEXT NOT NULL
    );
  `);
  if (
    !db
      .prepare('PRAGMA table_info(v4_task_plans)')
      .all()
      .some(col => col.name === 'verified_candidate_json')
  ) {
    db.exec(
      'ALTER TABLE v4_task_plans ADD COLUMN verified_candidate_json TEXT',
    );
  }
  if (
    !db
      .prepare('PRAGMA table_info(v4_ship_reviews)')
      .all()
      .some(col => col.name === 'candidate_fingerprint')
  ) {
    db.exec(
      'ALTER TABLE v4_ship_reviews ADD COLUMN candidate_fingerprint TEXT',
    );
  }
  if (
    !db
      .prepare('PRAGMA table_info(v4_scoped_edit_receipts)')
      .all()
      .some(column => column.name === 'artifact_json')
  ) {
    db.exec(
      'ALTER TABLE v4_scoped_edit_receipts ADD COLUMN artifact_json TEXT',
    );
  }
  const decisionColumns = db
    .prepare('PRAGMA table_info(v4_decision_items)')
    .all();
  if (!decisionColumns.some(column => column.name === 'source_post_id'))
    db.exec('ALTER TABLE v4_decision_items ADD COLUMN source_post_id TEXT');
  if (!decisionColumns.some(column => column.name === 'choice_key'))
    db.exec('ALTER TABLE v4_decision_items ADD COLUMN choice_key TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_v4_decision_items_source_choice
    ON v4_decision_items(session_id, source_post_id, choice_key)
    WHERE source_post_id IS NOT NULL AND choice_key IS NOT NULL`);
  if (
    !db
      .prepare('PRAGMA table_info(v4_master_sessions)')
      .all()
      .some(column => column.name === 'session_kind')
  ) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`ALTER TABLE v4_master_sessions ADD COLUMN session_kind TEXT NOT NULL
        DEFAULT 'workspace' CHECK(session_kind IN ('workspace','demo','benchmark'))`);
      const mark = db.prepare(
        "UPDATE v4_master_sessions SET session_kind = 'demo' WHERE id = ?",
      );
      for (const row of db
        .prepare('SELECT id, workspace_path FROM v4_master_sessions')
        .all()) {
        if (isDemoWorkspacePath(String(row.workspace_path)))
          mark.run(String(row.id));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  if (
    !db
      .prepare('PRAGMA table_info(v4_master_sessions)')
      .all()
      .some(column => column.name === 'title_customized')
  ) {
    db.exec(
      'ALTER TABLE v4_master_sessions ADD COLUMN title_customized INTEGER NOT NULL DEFAULT 0',
    );
  }
  if (
    !db
      .prepare('PRAGMA table_info(v4_master_sessions)')
      .all()
      .some(column => column.name === 'permission_mode')
  ) {
    db.exec(
      "ALTER TABLE v4_master_sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'full-access' CHECK(permission_mode IN ('ask','accept-edits','auto','full-access'))",
    );
  }
  initWorkspaceSuiteSchema(db);
  initOrchestrationSchema(db);
  initChiefThreadSchema(db);
  migrateScopedEditReceiptsFk(db);
  ensureV4CollabDocRevisionColumns(db);
  db.exec(`DROP VIEW IF EXISTS v4_visible_inbox_items;
    DROP VIEW IF EXISTS v4_rewound_threads;
    CREATE VIEW v4_rewound_threads AS
    SELECT id AS thread_id FROM chief_threads JOIN v4_rewound_posts ON post_id=source_post_id;
    CREATE VIEW v4_visible_inbox_items AS
    SELECT i.* FROM v4_inbox_items i WHERE NOT EXISTS (
      SELECT 1 FROM v4_removed_threads r WHERE i.entity_type='thread' AND i.entity_id=r.thread_id
    ) AND NOT EXISTS (
      SELECT 1 FROM v4_rewound_threads r WHERE r.thread_id=CASE i.entity_type
        WHEN 'thread' THEN i.entity_id
        WHEN 'task' THEN coalesce((SELECT linked_entity_id FROM v4_engineering_tasks
          WHERE id=i.entity_id AND linked_entity_type='thread'),i.source_label) END
    ) AND NOT EXISTS (
      SELECT 1 FROM v4_decision_items d JOIN v4_rewound_posts r ON r.post_id=d.source_post_id
      WHERE i.entity_type='decision' AND d.id=i.entity_id
    );`);
}

function migrateScopedEditReceiptsFk(db: DatabaseSync): void {
  const fks = db
    .prepare('PRAGMA foreign_key_list(v4_scoped_edit_receipts)')
    .all() as Array<{table?: string}>;
  if (!fks.some(fk => fk.table === 'v4_swarm_threads')) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec(`
      CREATE TABLE v4_scoped_edit_receipts_new (
        thread_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES v4_master_sessions(id) ON DELETE CASCADE,
        recipe_version INTEGER NOT NULL,
        receipt_json TEXT NOT NULL,
        artifact_json TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO v4_scoped_edit_receipts_new (thread_id, session_id, recipe_version, receipt_json, artifact_json, created_at)
      SELECT thread_id, session_id, recipe_version, receipt_json, artifact_json, created_at FROM v4_scoped_edit_receipts;
      DROP TABLE v4_scoped_edit_receipts;
      ALTER TABLE v4_scoped_edit_receipts_new RENAME TO v4_scoped_edit_receipts;
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function ensureV4CollabDocRevisionColumns(db: DatabaseSync): void {
  const columns = db
    .prepare('PRAGMA table_info(v4_collab_doc_revisions)')
    .all() as Array<{name?: string}>;
  if (!columns.length) return;
  const existing = new Set(columns.map(col => String(col.name ?? '')));
  const additions: ReadonlyArray<readonly [string, string]> = [
    ['change_id', 'TEXT'],
    ['amendment_id', 'TEXT'],
    ['doc_rel_path', 'TEXT'],
    ['spec_ref_sha', 'TEXT'],
    ['freeze_manifest_json', 'TEXT'],
    ['affected_req_ids_json', 'TEXT'],
    ['invalidation_plan_json', 'TEXT'],
    ['snapshot_files_json', 'TEXT'],
    ['reverted_from_amendment_id', 'TEXT'],
    ['derived_task_cards_json', 'TEXT'],
  ];
  for (const [name, definition] of additions) {
    if (!existing.has(name)) {
      db.exec(
        `ALTER TABLE v4_collab_doc_revisions ADD COLUMN ${name} ${definition}`,
      );
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_v4_doc_revisions_change
      ON v4_collab_doc_revisions(change_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_v4_doc_revisions_amendment
      ON v4_collab_doc_revisions(amendment_id);
  `);
}

function migrateCommandApprovals(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(v4_command_approvals)').all();
  if (!columns.length) return;
  if (!columns.some(column => column.name === 'worker_scope'))
    db.exec(
      'ALTER TABLE v4_command_approvals ADD COLUMN worker_scope INTEGER NOT NULL DEFAULT 0',
    );
  for (const name of [
    'source_post_id',
    'request_key',
    'response_kind',
    'expires_at',
    'worker_dispatch_id',
  ]) {
    if (!columns.some(column => column.name === name))
      db.exec(`ALTER TABLE v4_command_approvals ADD COLUMN ${name} TEXT`);
  }
}
