import {basename} from 'node:path';
/**
 * SQLite schema for the Harnessless Software-Engineering Workspace Suite.
 * Called inside `initV4Schema` so every database instance gets these tables
 * automatically with zero migration friction.
 */

import type {DatabaseSync} from 'node:sqlite';

export function initWorkspaceSuiteSchema(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS v4_suite_projection_state(
      source_key TEXT PRIMARY KEY,session_id TEXT NOT NULL,revision TEXT NOT NULL,record_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_suite_projection_record ON v4_suite_projection_state(record_id);
    CREATE TABLE IF NOT EXISTS v4_dashboard_layouts (
      view_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      widgets_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_meetings (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled',
      scheduled_start TEXT NOT NULL,
      scheduled_end TEXT NOT NULL,
      repo_label TEXT NOT NULL DEFAULT '',
      participants_json TEXT NOT NULL,
      agenda_json TEXT NOT NULL,
      summary_markdown TEXT NOT NULL DEFAULT '',
      linked_note_id TEXT,
      linked_adr_note_id TEXT,
      linked_task_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_meetings_start
      ON v4_meetings(scheduled_start ASC);

    CREATE TABLE IF NOT EXISTS v4_meeting_turns (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES v4_meetings(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      speaker_id TEXT NOT NULL,
      speaker_name TEXT NOT NULL,
      speaker_role TEXT NOT NULL,
      vendor_brand TEXT NOT NULL,
      model_label TEXT NOT NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      mentioned_agents_json TEXT NOT NULL DEFAULT '[]',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      live_cli_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_meeting_turns_meeting
      ON v4_meeting_turns(meeting_id, seq ASC);

    CREATE TABLE IF NOT EXISTS v4_whiteboards (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      title TEXT NOT NULL,
      template TEXT NOT NULL DEFAULT 'architecture',
      summary TEXT NOT NULL DEFAULT '',
      collaborators_json TEXT NOT NULL DEFAULT '[]',
      elements_json TEXT NOT NULL DEFAULT '[]',
      embedded_entities_json TEXT NOT NULL DEFAULT '[]',
      excalidraw_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_whiteboards_updated
      ON v4_whiteboards(updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_notes (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      meeting_id TEXT,
      kind TEXT NOT NULL DEFAULT 'manual',
      doc_format TEXT NOT NULL DEFAULT 'markdown',
      title TEXT NOT NULL,
      content_markdown TEXT NOT NULL DEFAULT '',
      author_name TEXT NOT NULL DEFAULT 'Engineer',
      vendor_brand TEXT NOT NULL DEFAULT 'human',
      workflow_label TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      file_size_label TEXT NOT NULL DEFAULT '4 KB',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_notes_updated
      ON v4_notes(pinned DESC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_suite_legacy_samples (
      table_name TEXT NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY(table_name, record_id)
    );

    CREATE TABLE IF NOT EXISTS v4_suite_archived_tasks (task_id TEXT PRIMARY KEY);

    CREATE TABLE IF NOT EXISTS v4_engineering_tasks (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      priority TEXT NOT NULL DEFAULT 'medium',
      assignee_name TEXT NOT NULL DEFAULT 'Unassigned',
      assignee_vendor TEXT NOT NULL DEFAULT 'unassigned',
      linked_entity_type TEXT,
      linked_entity_id TEXT,
      linked_entity_label TEXT NOT NULL DEFAULT '',
      repo_label TEXT NOT NULL DEFAULT 'Harnessless',
      due_label TEXT NOT NULL DEFAULT 'This week',
      dispatch_status TEXT NOT NULL DEFAULT 'idle',
      dispatch_output TEXT NOT NULL DEFAULT '',
      dispatch_run_id TEXT,
      dispatch_run_json TEXT,
      context_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_eng_tasks_status
      ON v4_engineering_tasks(status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_automation_workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      trigger_type TEXT NOT NULL,
      trigger_expr TEXT NOT NULL,
      schedule_label TEXT NOT NULL DEFAULT 'When it happens',
      steps_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      run_count INTEGER NOT NULL DEFAULT 0,
      last_run_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'never',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_automation_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES v4_automation_workflows(id) ON DELETE CASCADE,
      workflow_name TEXT NOT NULL,
      trigger_source TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_entities_json TEXT NOT NULL DEFAULT '[]',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_auto_runs_wf
      ON v4_automation_runs(workflow_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS v4_inbox_items (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      category TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'normal',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      source_label TEXT NOT NULL DEFAULT '',
      vendor_brand TEXT NOT NULL DEFAULT 'pi',
      entity_type TEXT,
      entity_id TEXT,
      read INTEGER NOT NULL DEFAULT 0,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolution_note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_inbox_created
      ON v4_inbox_items(resolved ASC, read ASC, created_at DESC);

    CREATE TABLE IF NOT EXISTS v4_message_threads (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      title TEXT NOT NULL,
      channel_tag TEXT NOT NULL DEFAULT 'architecture',
      workflow_label TEXT NOT NULL DEFAULT '',
      spec_label TEXT NOT NULL DEFAULT '',
      participants_json TEXT NOT NULL DEFAULT '[]',
      unread_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      last_preview TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS v4_message_items (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES v4_message_threads(id) ON DELETE CASCADE,
      author_name TEXT NOT NULL,
      author_kind TEXT NOT NULL,
      vendor_brand TEXT NOT NULL,
      model_label TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_msg_items_thread
      ON v4_message_items(thread_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS v4_workspace_memories (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      agent_name TEXT NOT NULL,
      vendor_brand TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      retention_days INTEGER NOT NULL DEFAULT 90,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_v4_memories_updated
      ON v4_workspace_memories(pinned DESC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS v4_app_integrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      icon_key TEXT NOT NULL,
      description TEXT NOT NULL,
      connected INTEGER NOT NULL DEFAULT 0,
      essential INTEGER NOT NULL DEFAULT 0,
      config_summary TEXT NOT NULL DEFAULT '',
      status_text TEXT NOT NULL DEFAULT 'Not connected',
      updated_at TEXT NOT NULL
    );
  `);
  const meetingColumns = db.prepare('PRAGMA table_info(v4_meetings)').all();
  if (!meetingColumns.some(column => column['name'] === 'linked_adr_note_id')) {
    db.exec('ALTER TABLE v4_meetings ADD COLUMN linked_adr_note_id TEXT');
  }
  const taskColumns = db
    .prepare('PRAGMA table_info(v4_engineering_tasks)')
    .all();
  if (!taskColumns.some(column => column['name'] === 'dispatch_run_id')) {
    db.exec('ALTER TABLE v4_engineering_tasks ADD COLUMN dispatch_run_id TEXT');
  }
  if (!taskColumns.some(column => column['name'] === 'dispatch_run_json')) {
    db.exec(
      'ALTER TABLE v4_engineering_tasks ADD COLUMN dispatch_run_json TEXT',
    );
  }
  if (!taskColumns.some(column => column['name'] === 'context_json')) {
    db.exec('ALTER TABLE v4_engineering_tasks ADD COLUMN context_json TEXT');
    const rows = db
      .prepare(
        `
      SELECT t.id, r.local_path, r.verify_command
      FROM v4_engineering_tasks t
      JOIN v4_master_sessions s ON s.id = t.session_id AND s.session_kind = 'workspace'
      JOIN repositories r ON r.id = s.repo_id AND r.hub_id = s.hub_id
    `,
      )
      .all();
    const save = db.prepare(`UPDATE v4_engineering_tasks SET repo_label = ?,
      context_json = json_object('repoPath', ?, 'verifyCommand', ?, 'proposedPaths', json('[]'))
      WHERE id = ?`);
    for (const row of rows) {
      const path = String(row['local_path']);
      save.run(
        basename(path),
        path,
        String(row['verify_command']),
        String(row['id']),
      );
    }
  }
}
