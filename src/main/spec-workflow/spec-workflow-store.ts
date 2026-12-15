import type {DatabaseSync} from 'node:sqlite';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';

const initializedDbs = new WeakSet<DatabaseSync>();

export class SpecWorkflowStore {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    if (!initializedDbs.has(db)) {
      this.initSchema();
      initializedDbs.add(db);
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS req_spec_workflows (
        id TEXT PRIMARY KEY,
        change_id TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        status TEXT NOT NULL,
        review_group_id TEXT,
        record_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_req_spec_workflows_ws
        ON req_spec_workflows (workspace_path, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_req_spec_workflows_change
        ON req_spec_workflows (workspace_path, change_id);
    `);
  }

  save(workflow: RequirementSpecWorkflow): RequirementSpecWorkflow {
    this.db
      .prepare(
        `INSERT INTO req_spec_workflows
          (id, change_id, workspace_path, status, review_group_id, record_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          change_id = excluded.change_id,
          workspace_path = excluded.workspace_path,
          status = excluded.status,
          review_group_id = excluded.review_group_id,
          record_json = excluded.record_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        workflow.id,
        workflow.changeId,
        workflow.workspacePath,
        workflow.status,
        workflow.reviewGroupId,
        JSON.stringify(workflow),
        workflow.createdAt,
        workflow.updatedAt,
      );
    return workflow;
  }

  get(id: string): RequirementSpecWorkflow | null {
    const row = this.db
      .prepare('SELECT record_json FROM req_spec_workflows WHERE id = ?')
      .get(id) as {record_json?: string} | undefined;
    if (!row?.record_json) return null;
    return JSON.parse(row.record_json) as RequirementSpecWorkflow;
  }

  findByChangeId(
    workspacePath: string,
    changeId: string,
  ): RequirementSpecWorkflow | null {
    return SpecWorkflowStore.readByChangeId(this.db, workspacePath, changeId);
  }

  static readByChangeId(
    db: DatabaseSync,
    workspacePath: string,
    changeId: string,
  ): RequirementSpecWorkflow | null {
    const row = db
      .prepare(
        `SELECT record_json FROM req_spec_workflows
         WHERE workspace_path = ? COLLATE ${process.platform === 'win32' ? 'NOCASE' : 'BINARY'} AND change_id = ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(workspacePath, changeId) as {record_json?: string} | undefined;
    if (!row?.record_json) return null;
    return JSON.parse(row.record_json) as RequirementSpecWorkflow;
  }

  list(workspacePath?: string): RequirementSpecWorkflow[] {
    const rows = workspacePath
      ? (this.db
          .prepare(
            `SELECT record_json FROM req_spec_workflows
             WHERE workspace_path = ? COLLATE ${process.platform === 'win32' ? 'NOCASE' : 'BINARY'}
             ORDER BY updated_at DESC, id DESC`,
          )
          .all(workspacePath) as Array<{record_json: string}>)
      : (this.db
          .prepare(
            `SELECT record_json FROM req_spec_workflows
             ORDER BY updated_at DESC, id DESC`,
          )
          .all() as Array<{record_json: string}>);
    return rows.map(r => JSON.parse(r.record_json) as RequirementSpecWorkflow);
  }
}
