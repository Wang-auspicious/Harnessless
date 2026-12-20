import {checkSourceWrite} from './user-input.ts';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';
import {
  directoryIdentity,
  matchesProject,
} from '../persistence/project-identity.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';
import type {DatabaseSync} from 'node:sqlite';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';

export function packageEntry(root: string, path: string, directory = false) {
  return projectEntry(root, path, directory) === 'available';
}

export function projectEntry(root: string, path: string, directory: boolean) {
  if (!isSafeRelativeFilePath(path)) return 'unsafe';
  try {
    let current = root;
    const parts = path.split('/');
    for (const [i, part] of parts.entries()) {
      current = join(current, part);
      const stat = lstatSync(current, {throwIfNoEntry: false});
      if (!stat) return 'missing';
      if (stat.isSymbolicLink()) return 'unsafe';
      if (i === parts.length - 1 && !directory)
        return stat.isFile() && stat.nlink === 1 ? 'available' : 'unsafe';
      if (!stat.isDirectory()) return 'unsafe';
    }
    return directory ? 'available' : 'unsafe';
  } catch {
    return 'unsafe';
  }
}

export function workflowOwner(w: RequirementSpecWorkflow) {
  const current = directoryIdentity(w.workspacePath);
  if (!current) return false;
  if (!w.createdAt && !w.projectIdentity && w.freezeManifest) {
    try {
      const dir = 'docs/changes/' + w.changeId;
      return (
        w.freezeManifest.changeDir === dir &&
        w.freezeManifest.files.length > 0 &&
        w.freezeManifest.files.every(
          ({relPath, sha256}) =>
            relPath.startsWith(dir + '/') &&
            packageEntry(w.workspacePath, relPath) &&
            createHash('sha256')
              .update(readFileSync(join(w.workspacePath, relPath)))
              .digest('hex') === sha256,
        )
      );
    } catch {
      return false;
    }
  }
  return matchesProject(current, w.projectIdentity, w.createdAt);
}

export function availableWorkflow(w: RequirementSpecWorkflow) {
  if (!workflowOwner(w)) return false;
  const base = 'docs/changes/' + w.changeId;
  if (!packageEntry(w.workspacePath, base, true)) return false;
  const docs = (w.generatedFiles ?? []).filter(
    p => p.startsWith(base + '/') && p.endsWith('.md'),
  );
  if (!docs.length && w.reviewRounds?.length && !w.freezeManifest) return false;
  return (
    docs.every(path => packageEntry(w.workspacePath, path)) &&
    (!w.freezeManifest ||
      w.freezeManifest.files.every(file =>
        packageEntry(w.workspacePath, file.relPath),
      ))
  );
}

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
    const prior = this.history(workflow.id);
    checkSourceWrite(prior, workflow);
    const stored = this.db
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
          updated_at = excluded.updated_at
          WHERE json_extract(req_spec_workflows.record_json,'$.userInput.digest') IS ?`,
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
        prior?.userInput?.digest ?? null,
      );
    if (!stored.changes)
      throw Error('Source changed concurrently. Reload the current workflow.');
    return workflow;
  }

  get(id: string) {
    const record = this.history(id);
    return record && workflowOwner(record) ? record : null;
  }

  history(id: string): RequirementSpecWorkflow | null {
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
    const record = this.recordByChangeId(db, workspacePath, changeId);
    return record && availableWorkflow(record) ? record : null;
  }
  static recordByChangeId(
    db: DatabaseSync,
    workspacePath: string,
    changeId: string,
  ) {
    const row = db
      .prepare(
        `SELECT record_json FROM req_spec_workflows
         WHERE workspace_path = ? COLLATE ${process.platform === 'win32' ? 'NOCASE' : 'BINARY'} AND change_id = ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(workspacePath, changeId) as {record_json?: string} | undefined;
    if (!row?.record_json) return null;
    const record = JSON.parse(row.record_json) as RequirementSpecWorkflow;
    return record;
  }

  list(workspacePath?: string): RequirementSpecWorkflow[] {
    return this.historyList(workspacePath).filter(availableWorkflow);
  }

  historyList(workspacePath?: string) {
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
