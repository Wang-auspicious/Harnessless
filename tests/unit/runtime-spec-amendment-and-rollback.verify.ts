import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {BotGroupRuntime} from '../../src/main/bots/bot-group-runtime.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {chiefToolSchemas} from '../../src/main/bots/chief-tool-contract.ts';
import {createChiefTools} from '../../src/main/bots/chief-tools.ts';
import type {MasterAgentEngine} from '../../src/main/bots/master-agent.ts';
import {handleV4Route} from '../../src/main/daemon/v4-routes.ts';
import {DispatchOutboxFencing} from '../../src/main/orchestration/dispatch-outbox-fencing.ts';
import type {ForgeStore} from '../../src/main/persistence/database.ts';
import {directoryIdentity} from '../../src/main/persistence/project-identity.ts';
import {runSchemaMigrations} from '../../src/main/persistence/schema.ts';
import {initV4Schema} from '../../src/main/persistence/v4-schema.ts';
import {listChangePackageFiles} from '../../src/main/spec-workflow/change-package-documents.ts';
import {runConsistencyGate} from '../../src/main/spec-workflow/doc-consistency-gate.ts';
import {applyRuntimeSpecAmendmentCore} from '../../src/main/spec-workflow/runtime-spec-amendment.ts';
import {
  captureSpecHistorySnapshot,
  detectGitRepository,
  normalizeLfUtf8,
  sha256NormalizedUtf8,
  specHistoryRefName,
} from '../../src/main/spec-workflow/spec-history-snapshot.ts';
import {SpecWorkflowService} from '../../src/main/spec-workflow/spec-workflow-service.ts';
import {taskCardDigest} from '../../src/main/spec-workflow/task-plan.ts';
import {ForgeError} from '../../src/shared/errors.ts';
import type {
  RequirementSpecWorkflow,
  SpecFreezeManifest,
  SpecFrozenFileDigest,
} from '../../src/shared/spec-workflow.ts';

function gitExec(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r?\n$/, '');
}

function writeUtf8Lf(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), {recursive: true});
  writeFileSync(filePath, normalizeLfUtf8(content), 'utf8');
}

function snapshotDiskFiles(
  workspacePath: string,
  changeId: string,
): Record<string, string> {
  const files = listChangePackageFiles(workspacePath, changeId);
  const out: Record<string, string> = {};
  for (const rel of files) {
    out[rel] = normalizeLfUtf8(readFileSync(join(workspacePath, rel), 'utf8'));
  }
  return out;
}

interface FrozenFixture {
  readonly rootDir: string;
  readonly workspacePath: string;
  readonly db: DatabaseSync;
  readonly service: SpecWorkflowService;
  readonly fencing: DispatchOutboxFencing;
  readonly workflow: RequirementSpecWorkflow;
  readonly sessionId: string;
  readonly changeId: string;
  readonly activeDispatchIdT5: string;
  readonly cleanup: () => void;
}

function createFrozenFixture(options: {
  readonly withGit: boolean;
}): FrozenFixture {
  const rootDir = mkdtempSync(
    join(tmpdir(), options.withGit ? 'hl-amend-git-' : 'hl-amend-nogit-'),
  );
  const workspacePath = join(rootDir, 'target-project');
  const botDir = join(rootDir, 'bots');
  mkdirSync(workspacePath, {recursive: true});
  mkdirSync(botDir, {recursive: true});

  const changeId = 'chg-chronology-date-spec';
  const sessionId = 'sess-runtime-amend-1';
  const now = '2026-12-23T08:00:00.000Z';
  const changeDir = join(workspacePath, 'docs', 'changes', changeId);
  mkdirSync(join(changeDir, 'tasks'), {recursive: true});

  const proposalMd = [
    '---',
    `id: ${changeId}-proposal`,
    'project: target-project',
    'description: Chronology archival pipeline',
    'type: proposal',
    'version: 1.0.0',
    'status: frozen',
    'depends_on: []',
    `updated_at: ${now}`,
    '---',
    '',
    '# Proposal',
    '- [user_fact] Build chronology ingestion, date parsing, and export modules.',
    '',
  ].join('\n');

  const prdMd = [
    '---',
    `id: ${changeId}-prd`,
    'project: target-project',
    'description: Product requirements for chronology modules',
    'type: prd',
    'version: 1.0.0',
    'status: frozen',
    'depends_on:',
    '  - proposal@1.0.0',
    `updated_at: ${now}`,
    '---',
    '',
    '# PRD',
    '- REQ-01: WHEN raw source entries arrive THE SYSTEM SHALL normalize source provenance metadata.',
    '- REQ-02: WHEN parsing historical travel dates THE SYSTEM SHALL require exact YYYY-MM-DD dates.',
    '- REQ-03: WHEN exporting compiled entries THE SYSTEM SHALL produce deterministic JSON lines.',
    '',
    'GIVEN valid archival records WHEN processed THEN output passes schema checks.',
    '',
  ].join('\n');

  const designMd = [
    '---',
    `id: ${changeId}-design`,
    'project: target-project',
    'description: Module design',
    'type: design',
    'version: 1.0.0',
    'status: frozen',
    'depends_on:',
    '  - prd@1.0.0',
    `updated_at: ${now}`,
    '---',
    '',
    '# Design',
    'Modules: ingest (`REQ-01`), date-parser (`REQ-02`), exporter (`REQ-03`).',
    '',
  ].join('\n');

  const specMd = [
    '---',
    `id: ${changeId}-spec`,
    'project: target-project',
    'description: Detailed specification',
    'type: spec',
    'version: 1.0.0',
    'status: frozen',
    'depends_on:',
    '  - prd@1.0.0',
    '  - design@1.0.0',
    `updated_at: ${now}`,
    '---',
    '',
    '# Specification',
    '## REQ-01 Source Provenance',
    'Normalize archive title and folio reference.',
    '',
    '## REQ-02 Historical Date Format',
    'Historical dates must match strict YYYY-MM-DD format without partial year fallback.',
    '',
    '## REQ-03 Deterministic Export',
    'Serialize normalized rows sorted by entry id.',
    '',
  ].join('\n');

  const tasksMd = [
    '---',
    `id: ${changeId}-tasks`,
    'project: target-project',
    'description: Executable task plan',
    'type: tasks',
    'version: 1.0.0',
    'status: frozen',
    'depends_on:',
    '  - spec@1.0.0',
    `updated_at: ${now}`,
    '---',
    '',
    '# Tasks',
    '## Stage 1 Core Pipeline',
    '- [x] **Task 1.1.1** Build source provenance loader <!-- id:1.1.1 parent:- deps:- owner:core-builder scope:src/provenance.ts req:REQ-01 cp:cp-1.1.1 verify:node --test tests/provenance.test.ts -->',
    '  - 解析文献来源与页码字段',
    '  - 限制：仅修改 src/provenance.ts',
    '  - 验收：运行 tests/provenance.test.ts 全部通过',
    '- [x] **Task 1.1.2** Add source provenance deduplication <!-- id:1.1.2 parent:- deps:1.1.1 owner:core-builder scope:src/provenance-dedup.ts req:REQ-01 cp:cp-1.1.2 verify:node --test tests/provenance-dedup.test.ts -->',
    '  - 对重复条目执行幂等去重',
    '  - 限制：仅修改 src/provenance-dedup.ts',
    '  - 验收：运行 tests/provenance-dedup.test.ts 全部通过',
    '- [x] **Task 1.1.3** Implement strict YYYY-MM-DD historical date parser <!-- id:1.1.3 parent:- deps:- owner:core-builder scope:src/date-parser.ts req:REQ-02 cp:cp-1.1.3 verify:node --test tests/date-parser.test.ts -->',
    '  - 按严格 YYYY-MM-DD 格式校验历史日期',
    '  - 限制：仅修改 src/date-parser.ts',
    '  - 验收：运行 tests/date-parser.test.ts 严格校验 YYYY-MM-DD 通过',
    '- [x] **Task 1.1.4** Implement deterministic JSONL exporter <!-- id:1.1.4 parent:- deps:- owner:core-builder scope:src/exporter.ts req:REQ-03 cp:cp-1.1.4 verify:node --test tests/exporter.test.ts -->',
    '  - 按条目编号稳定输出 JSONL',
    '  - 限制：仅修改 src/exporter.ts',
    '  - 验收：运行 tests/exporter.test.ts 全部通过',
    '- [ ] **Task 1.1.5** Build timeline range index from parsed dates <!-- id:1.1.5 parent:- deps:1.1.3 owner:core-builder scope:src/timeline-index.ts req:REQ-02 cp:cp-1.1.5 verify:node --test tests/timeline-index.test.ts -->',
    '  - 基于解析日期构建年份与区间索引',
    '  - 限制：仅修改 src/timeline-index.ts',
    '  - 验收：运行 tests/timeline-index.test.ts 校验区间索引一致',
    '- [ ] **Task 1.1.6** Add export checksum manifest <!-- id:1.1.6 parent:- deps:1.1.4 owner:core-builder scope:src/export-manifest.ts req:REQ-03 cp:cp-1.1.6 verify:node --test tests/export-manifest.test.ts -->',
    '  - 为导出文件生成 SHA-256 校验清单',
    '  - 限制：仅修改 src/export-manifest.ts',
    '  - 验收：运行 tests/export-manifest.test.ts 校验摘要匹配',
    '',
  ].join('\n');

  const taskCard113 = [
    '---',
    `id: ${changeId}-task-1.1.3`,
    'project: target-project',
    'description: Task 1.1.3',
    'type: tasks',
    'version: 1.0.0',
    'status: frozen',
    'depends_on: [tasks@1.0.0]',
    `updated_at: ${now}`,
    '---',
    '',
    '# Task 1.1.3 Implement strict YYYY-MM-DD historical date parser',
    '',
    '对应需求：REQ-02',
    '目标文件：src/date-parser.ts',
    '依赖：-',
    '检查点：cp-1.1.3',
    '',
    '## 具体任务内容',
    '',
    '1. 按严格 YYYY-MM-DD 格式校验历史日期',
    '2. 验收：运行 tests/date-parser.test.ts 严格校验 YYYY-MM-DD 通过',
    '',
    '## 禁止事项',
    '限制：仅修改 src/date-parser.ts',
    '仅修改目标文件，遵守已审规格及其 Non-Goals。禁止修改验收契约。',
    '',
    '## 完成校验命令',
    '',
    '~~~sh',
    'node --test tests/date-parser.test.ts',
    '~~~',
    '',
  ].join('\n');

  const taskCard115 = [
    '---',
    `id: ${changeId}-task-1.1.5`,
    'project: target-project',
    'description: Task 1.1.5',
    'type: tasks',
    'version: 1.0.0',
    'status: frozen',
    'depends_on: [tasks@1.0.0]',
    `updated_at: ${now}`,
    '---',
    '',
    '# Task 1.1.5 Build timeline range index from parsed dates',
    '',
    '对应需求：REQ-02',
    '目标文件：src/timeline-index.ts',
    '依赖：1.1.3',
    '检查点：cp-1.1.5',
    '',
    '## 具体任务内容',
    '',
    '1. 基于解析日期构建年份与区间索引',
    '2. 验收：运行 tests/timeline-index.test.ts 校验区间索引一致',
    '',
    '## 禁止事项',
    '限制：仅修改 src/timeline-index.ts',
    '仅修改目标文件，遵守已审规格及其 Non-Goals。禁止修改验收契约。',
    '',
    '## 完成校验命令',
    '',
    '~~~sh',
    'node --test tests/timeline-index.test.ts',
    '~~~',
    '',
  ].join('\n');

  const taskCard116 = [
    '---',
    `id: ${changeId}-task-1.1.6`,
    'project: target-project',
    'description: Task 1.1.6',
    'type: tasks',
    'version: 1.0.0',
    'status: frozen',
    'depends_on: [tasks@1.0.0]',
    `updated_at: ${now}`,
    '---',
    '',
    '# Task 1.1.6 Add export checksum manifest',
    '',
    '对应需求：REQ-03',
    '目标文件：src/export-manifest.ts',
    '依赖：1.1.4',
    '检查点：cp-1.1.6',
    '',
    '## 具体任务内容',
    '',
    '1. 为导出文件生成 SHA-256 校验清单',
    '2. 验收：运行 tests/export-manifest.test.ts 校验摘要匹配',
    '',
    '## 禁止事项',
    '限制：仅修改 src/export-manifest.ts',
    '仅修改目标文件，遵守已审规格及其 Non-Goals。禁止修改验收契约。',
    '',
    '## 完成校验命令',
    '',
    '~~~sh',
    'node --test tests/export-manifest.test.ts',
    '~~~',
    '',
  ].join('\n');

  const testMd = [
    '---',
    `id: ${changeId}-test`,
    'project: target-project',
    'description: Verification matrix',
    'type: test',
    'version: 1.0.0',
    'status: frozen',
    'depends_on:',
    '  - spec@1.0.0',
    '  - tasks@1.0.0',
    `updated_at: ${now}`,
    '---',
    '',
    '# Runtime Environment',
    'Run `node --test` in an isolated workspace copy and assert exit code 0.',
    '',
    '- REQ-01: verify provenance loader & deduplication.',
    '- REQ-02: verify historical date parser & timeline index.',
    '- REQ-03: verify deterministic JSONL export & checksum manifest.',
    '',
  ].join('\n');

  const evidenceMd = [
    '---',
    `id: ${changeId}-evidence`,
    'project: target-project',
    'description: Freeze evidence',
    'type: evidence',
    'version: 1.0.0',
    'status: frozen',
    'depends_on:',
    '  - spec@1.0.0',
    '  - tasks@1.0.0',
    '  - test@1.0.0',
    `updated_at: ${now}`,
    '---',
    '',
    '# Freeze Evidence',
    'All baseline files verified.',
    '',
  ].join('\n');

  writeUtf8Lf(join(changeDir, 'proposal.md'), proposalMd);
  writeUtf8Lf(join(changeDir, 'prd.md'), prdMd);
  writeUtf8Lf(join(changeDir, 'design.md'), designMd);
  writeUtf8Lf(join(changeDir, 'spec.md'), specMd);
  writeUtf8Lf(join(changeDir, 'tasks.md'), tasksMd);
  writeUtf8Lf(join(changeDir, 'tasks', 'Task-1.1.3.md'), taskCard113);
  writeUtf8Lf(join(changeDir, 'tasks', 'Task-1.1.5.md'), taskCard115);
  writeUtf8Lf(join(changeDir, 'tasks', 'Task-1.1.6.md'), taskCard116);
  writeUtf8Lf(join(changeDir, 'test.md'), testMd);
  writeUtf8Lf(join(changeDir, 'evidence.md'), evidenceMd);
  writeUtf8Lf(join(workspacePath, 'README.md'), '# Target Project\n');

  if (options.withGit) {
    gitExec(workspacePath, ['init', '-q']);
    gitExec(workspacePath, ['config', 'user.name', 'Test Maintainer']);
    gitExec(workspacePath, ['config', 'user.email', 'maintainer@example.com']);
    gitExec(workspacePath, ['add', '.']);
    gitExec(workspacePath, [
      'commit',
      '-q',
      '-m',
      'initial frozen spec package',
    ]);
  }

  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runSchemaMigrations(db);
  initV4Schema(db);

  db.prepare(
    `INSERT INTO v4_master_sessions (
      id, title, title_customized, mode, execution_mode, permission_mode,
      workspace_path, session_kind, hub_id, repo_id, stage,
      created_at, updated_at
    ) VALUES (?, 'Chronology Session', 0, 'team', 'local', 'full-access', ?, 'workspace', 'hub-1', 'repo-1', 'executing', ?, ?)`,
  ).run(sessionId, workspacePath, now, now);

  const botWorkspaces = new BotWorkspaceStore(botDir);
  const botGroups = new BotGroupRuntime({
    db,
    botWorkspaces,
    gateway: {
      invokeAgentModel: async () => ({
        mode: 'local-deterministic' as const,
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: 'ok',
      }),
    },
  });
  const service = new SpecWorkflowService({
    db,
    botWorkspaces,
    botGroups,
  });

  const relFiles = listChangePackageFiles(workspacePath, changeId);
  const digests: SpecFrozenFileDigest[] = relFiles.map(relPath => {
    const text = normalizeLfUtf8(
      readFileSync(join(workspacePath, relPath), 'utf8'),
    );
    return {
      relPath,
      sha256: sha256NormalizedUtf8(text),
      bytes: Buffer.byteLength(text, 'utf8'),
    };
  });
  const report = runConsistencyGate(changeDir);
  assert.equal(
    report.ok,
    true,
    `fixture consistency gate failed: ${report.summary}`,
  );

  const manifest: SpecFreezeManifest = {
    frozenAt: now,
    changeDir: `docs/changes/${changeId}`,
    reviewRound: 1,
    consistencySummary: report.summary,
    files: digests,
  };

  const identity = directoryIdentity(workspacePath);
  assert.ok(identity, 'expected directory identity');

  const workflow: RequirementSpecWorkflow = {
    id: `wf-${changeId}`,
    changeId,
    workspacePath,
    projectName: 'target-project',
    projectIdentity: identity,
    rawRequest:
      'Chronology ingestion, historical date parser, and JSONL export',
    modules: ['provenance', 'date-parser', 'exporter'],
    status: 'frozen',
    grounding: {
      workspacePath,
      projectName: 'target-project',
      collectedAt: now,
      durationMs: 5,
      probes: {
        structure: {topDirs: ['docs'], sourceRoots: ['src'], configFiles: []},
        stackAndScripts: {
          ecosystem: 'node',
          packageName: 'target-project',
          scripts: {},
          keyDependencies: [],
        },
        docsAndBaseline: {
          hasConstraints: false,
          hasContext: false,
          hasDecisions: false,
          hasHandoff: false,
          hasAgentsGuide: false,
          hasReadme: true,
          existingSpecs: [],
          existingChanges: [changeId],
        },
        testsAndVcs: {
          testDirs: ['tests'],
          testFileCount: 6,
          isGitRepo: options.withGit,
          branch: options.withGit ? 'main' : null,
          headSha: null,
          dirtyCount: 0,
        },
      },
      evidenceItems: [],
      risks: [],
    },
    requirements: [],
    runtimeEnvSetup: 'node --test',
    nonGoals: [],
    openQuestions: [],
    humanConfirmed: true,
    reviewGroupId: null,
    reviewRounds: [],
    critiqueFindings: [],
    generatedFiles: relFiles,
    derivedTaskCards: {
      [`docs/changes/${changeId}/tasks/Task-1.1.3.md`]:
        taskCardDigest(taskCard113),
      [`docs/changes/${changeId}/tasks/Task-1.1.5.md`]:
        taskCardDigest(taskCard115),
      [`docs/changes/${changeId}/tasks/Task-1.1.6.md`]:
        taskCardDigest(taskCard116),
    },
    consistencyReport: report,
    freezeManifest: manifest,
    integrity: {
      ok: true,
      status: 'intact',
      checkedAt: now,
      missingFiles: [],
      modifiedFiles: [],
      consistencyOk: true,
      summary: `Frozen intact (${digests.length} files verified)`,
    },
    handedOffTaskIds: [],
    handedOffAt: null,
    createdAt: now,
    updatedAt: now,
  };
  service.store.save(workflow);

  // Seed engineering tasks (1.1.1..1.1.4 done, 1.1.5/1.1.6 open) + orch_tasks + active dispatch on 1.1.5.
  const insertEngTask = db.prepare(
    `INSERT INTO v4_engineering_tasks (
      id, session_id, title, description, status, priority, assignee_name, assignee_vendor,
      linked_entity_type, linked_entity_id, linked_entity_label, repo_label, due_label,
      dispatch_status, dispatch_output, context_json, created_at, updated_at
    ) VALUES (?, ?, ?, '', ?, 'medium', 'core-builder', 'codex', 'change_spec', ?, ?, 'target-project', 'This week', ?, '', '{}', ?, ?)`,
  );
  const taskSpecs: ReadonlyArray<readonly [string, string, string, string]> = [
    [
      'eng-1.1.1',
      '[1.1.1] Build source provenance loader',
      'done',
      'succeeded',
    ],
    [
      'eng-1.1.2',
      '[1.1.2] Add source provenance deduplication',
      'done',
      'succeeded',
    ],
    [
      'eng-1.1.3',
      '[1.1.3] Implement strict YYYY-MM-DD historical date parser',
      'done',
      'succeeded',
    ],
    [
      'eng-1.1.4',
      '[1.1.4] Implement deterministic JSONL exporter',
      'done',
      'succeeded',
    ],
    [
      'eng-1.1.5',
      '[1.1.5] Build timeline range index from parsed dates',
      'open',
      'running',
    ],
    ['eng-1.1.6', '[1.1.6] Add export checksum manifest', 'open', 'idle'],
  ];
  for (const [id, title, status, dispatchStatus] of taskSpecs) {
    insertEngTask.run(
      id,
      sessionId,
      title,
      status,
      changeId,
      changeId,
      dispatchStatus,
      now,
      now,
    );
  }

  db.prepare(
    `INSERT INTO orch_runs (id, session_id, objective, coordinator_handle, status, created_at, updated_at)
     VALUES ('run-1', ?, 'Chronology run', 'chief', 'active', ?, ?)`,
  ).run(sessionId, now, now);
  const insertOrchTask = db.prepare(
    `INSERT INTO orch_tasks (id, run_id, title, spec, status, deps_json, created_at, completed_at)
     VALUES (?, 'run-1', ?, 'spec', ?, '[]', ?, ?)`,
  );
  for (const code of ['1.1.1', '1.1.2', '1.1.3', '1.1.4']) {
    insertOrchTask.run(code, code, 'completed', now, now);
  }
  insertOrchTask.run('1.1.5', '1.1.5', 'dispatched', now, null);
  insertOrchTask.run('1.1.6', '1.1.6', 'ready', now, null);

  const fencing = new DispatchOutboxFencing(db);
  const d5 = fencing.enqueueDispatch({
    taskId: '1.1.5',
    fileScope: ['src/timeline-index.ts'],
    specVersion: '1.0.0',
  });
  fencing.markRunning(d5.dispatchId);

  return {
    rootDir,
    workspacePath,
    db,
    service,
    fencing,
    workflow,
    sessionId,
    changeId,
    activeDispatchIdT5: d5.dispatchId,
    cleanup: () => {
      try {
        db.close();
      } catch {
        // Ignore close error during cleanup.
      }
      rmSync(rootDir, {recursive: true, force: true});
    },
  };
}

test('Git workspace: runtime spec amendment updates docs, versions, derived cards, minimal invalidation, fencing epoch, and appends immutable revert on rollback', () => {
  const fx = createFrozenFixture({withGit: true});
  try {
    const headBefore = gitExec(fx.workspacePath, ['rev-parse', 'HEAD']);
    const indexStageBefore = gitExec(fx.workspacePath, ['ls-files', '--stage']);
    const filesBefore = snapshotDiskFiles(fx.workspacePath, fx.changeId);
    const digestsBefore = fx.service.getWorkflow(fx.workflow.id).freezeManifest!
      .files;

    const result = fx.service.applyRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      sessionId: fx.sessionId,
      summary: 'Allow YYYY and YYYY-Season partial historical dates in REQ-02',
      modifiedReqIds: ['REQ-02'],
      patches: [
        {
          relPath: `docs/changes/${fx.changeId}/prd.md`,
          beforeExcerpt:
            '- REQ-02: WHEN parsing historical travel dates THE SYSTEM SHALL require exact YYYY-MM-DD dates.',
          afterExcerpt:
            '- REQ-02: WHEN parsing historical travel dates THE SYSTEM SHALL accept YYYY-MM-DD, YYYY-MM, YYYY-Season, and YYYY dates with precision tags.',
        },
        {
          relPath: `docs/changes/${fx.changeId}/spec.md`,
          beforeExcerpt:
            'Historical dates must match strict YYYY-MM-DD format without partial year fallback.',
          afterExcerpt:
            'Historical dates accept YYYY-MM-DD, YYYY-MM, YYYY-Season, and YYYY with explicit precision metadata.',
        },
        {
          relPath: `docs/changes/${fx.changeId}/tasks.md`,
          beforeExcerpt:
            '- [x] **Task 1.1.3** Implement strict YYYY-MM-DD historical date parser <!-- id:1.1.3 parent:- deps:- owner:core-builder scope:src/date-parser.ts req:REQ-02 cp:cp-1.1.3 verify:node --test tests/date-parser.test.ts -->\n  - 按严格 YYYY-MM-DD 格式校验历史日期\n  - 限制：仅修改 src/date-parser.ts\n  - 验收：运行 tests/date-parser.test.ts 严格校验 YYYY-MM-DD 通过',
          afterExcerpt:
            '- [x] **Task 1.1.3** Implement flexible historical date parser (YYYY / Season / YYYY-MM-DD) <!-- id:1.1.3 parent:- deps:- owner:core-builder scope:src/date-parser.ts req:REQ-02 cp:cp-1.1.3 verify:node --test tests/date-parser.test.ts -->\n  - 支持 YYYY-MM-DD、YYYY-MM、YYYY-Season 与 YYYY 精度标签解析\n  - 限制：仅修改 src/date-parser.ts\n  - 验收：运行 tests/date-parser.test.ts 覆盖完整与模糊日期均通过',
        },
      ],
      approvedBy: {id: 'user-owner', name: 'Project Owner', kind: 'human'},
      triggerQuestionId: 'esc-date-precision',
    });

    // 1. Performance & frozen integrity invariants
    assert.ok(
      result.elapsedMs < 500,
      `Expected amendment elapsedMs < 500ms, got ${result.elapsedMs}ms`,
    );
    assert.ok(
      result.gitSnapshotMs < 50,
      `Expected Git snapshot step < 50ms, got ${result.gitSnapshotMs}ms`,
    );
    assert.ok(
      result.gitSpecRefSha && /^[0-9a-f]{40}$/.test(result.gitSpecRefSha),
    );
    assert.equal(result.newSpecVersion, '1.0.1');

    const amendedWf = fx.service.getWorkflow(fx.workflow.id);
    assert.equal(amendedWf.status, 'frozen');
    assert.equal(amendedWf.integrity?.ok, true);
    const readiness = fx.service.checkDispatchReadiness(
      fx.workspacePath,
      fx.changeId,
    );
    assert.equal(readiness.ready, true, readiness.reason);

    // 2. Git HEAD & .git/index untouched; dedicated ref has valid baseline + amendment commits
    assert.equal(gitExec(fx.workspacePath, ['rev-parse', 'HEAD']), headBefore);
    assert.equal(
      gitExec(fx.workspacePath, ['diff', '--cached', '--name-status']),
      '',
    );
    assert.equal(
      gitExec(fx.workspacePath, ['ls-files', '--stage']),
      indexStageBefore,
    );
    const porcelainLines = gitExec(fx.workspacePath, ['status', '--porcelain'])
      .split('\n')
      .filter(Boolean);
    assert.ok(
      porcelainLines.every(line =>
        line.startsWith(' M docs/changes/' + fx.changeId + '/'),
      ),
      `Unexpected git status entries: ${porcelainLines.join(' | ')}`,
    );

    const refName = specHistoryRefName(fx.changeId);
    assert.equal(
      gitExec(fx.workspacePath, ['rev-parse', refName]),
      result.gitSpecRefSha,
    );
    assert.equal(
      Number(gitExec(fx.workspacePath, ['rev-list', '--count', refName])),
      2,
    );
    const treeListing = gitExec(fx.workspacePath, [
      'ls-tree',
      '-r',
      '--name-only',
      result.gitSpecRefSha,
    ]).split('\n');
    assert.ok(treeListing.includes('prd.md'));
    assert.ok(treeListing.includes('tasks/Task-1.1.3.md'));
    assert.ok(treeListing.includes('tasks/Task-1.1.5.md'));
    assert.ok(treeListing.includes('tasks/Task-1.1.6.md'));
    // git fsck --strict must succeed with zero integrity or tree-sorting defects.
    gitExec(fx.workspacePath, ['fsck', '--strict']);

    // 3. Downstream YAML depends_on & derived Task-1.1.3.md synchronized
    const amendedDesign = readFileSync(
      join(fx.workspacePath, `docs/changes/${fx.changeId}/design.md`),
      'utf8',
    );
    assert.match(amendedDesign, /prd@1\.0\.1/);
    const amendedEvidence = readFileSync(
      join(fx.workspacePath, `docs/changes/${fx.changeId}/evidence.md`),
      'utf8',
    );
    assert.match(amendedEvidence, /spec@1\.0\.1/);
    assert.match(amendedEvidence, /tasks@1\.0\.1/);
    const amendedCard113 = readFileSync(
      join(fx.workspacePath, `docs/changes/${fx.changeId}/tasks/Task-1.1.3.md`),
      'utf8',
    );
    assert.match(amendedCard113, /status:\s*frozen/);
    assert.match(amendedCard113, /tasks@1\.0\.1/);
    assert.match(amendedCard113, /YYYY-Season/);

    // 4. Minimal invalidation: REQ-01 (1.1.1, 1.1.2) & REQ-03 (1.1.4, 1.1.6) stay green; REQ-02 (1.1.3, 1.1.5) paused
    assert.deepEqual([...result.invalidationPlan.greenCutoffTaskIds].sort(), [
      '1.1.1',
      '1.1.2',
      '1.1.4',
      '1.1.6',
    ]);
    assert.deepEqual([...result.invalidationPlan.pausedOnSpecTaskIds].sort(), [
      '1.1.3',
      '1.1.5',
    ]);
    assert.deepEqual(result.invalidationPlan.abortedScopeCutTaskIds, []);
    assert.deepEqual(result.uncheckedTaskIds, ['1.1.3']);

    const amendedTasksMd = readFileSync(
      join(fx.workspacePath, `docs/changes/${fx.changeId}/tasks.md`),
      'utf8',
    );
    assert.match(amendedTasksMd, /- \[x\] \*\*Task 1\.1\.1\*\*/);
    assert.match(amendedTasksMd, /- \[x\] \*\*Task 1\.1\.2\*\*/);
    assert.match(amendedTasksMd, /- \[ \] \*\*Task 1\.1\.3\*\*/);
    assert.match(amendedTasksMd, /- \[x\] \*\*Task 1\.1\.4\*\*/);

    const engStatus = (id: string) =>
      fx.db
        .prepare(
          'SELECT status, context_json FROM v4_engineering_tasks WHERE id = ?',
        )
        .get(id) as {status: string; context_json: string};
    assert.equal(engStatus('eng-1.1.1').status, 'done');
    assert.equal(engStatus('eng-1.1.2').status, 'done');
    assert.equal(engStatus('eng-1.1.4').status, 'done');
    assert.equal(engStatus('eng-1.1.3').status, 'open');
    assert.equal(
      (
        JSON.parse(engStatus('eng-1.1.3').context_json) as {
          needsReverify?: boolean;
        }
      ).needsReverify,
      true,
    );

    const orchStatus = (id: string) =>
      (
        fx.db.prepare('SELECT status FROM orch_tasks WHERE id = ?').get(id) as {
          status: string;
        }
      ).status;
    assert.equal(orchStatus('1.1.1'), 'completed');
    assert.equal(orchStatus('1.1.2'), 'completed');
    assert.equal(orchStatus('1.1.4'), 'completed');
    assert.equal(orchStatus('1.1.3'), 'ready');

    // Active running dispatch on 1.1.5 must be fenced by incremented dispatch_epoch.
    assert.equal(fx.fencing.currentEpoch('1.1.5'), 2);
    assert.throws(
      () => fx.fencing.recordHeartbeat(fx.activeDispatchIdT5, 1),
      /EPOCH_STALE/,
    );
    assert.throws(
      () => fx.fencing.settleDispatch(fx.activeDispatchIdT5, 1, 'succeeded'),
      /EPOCH_STALE/,
    );
    // Re-dispatching 1.1.5 cleanly succeeds with epoch=3 after fence.
    const redispatchedT5 = fx.fencing.enqueueDispatch({
      taskId: '1.1.5',
      fileScope: ['src/timeline-index.ts'],
      specVersion: result.newSpecVersion,
    });
    assert.equal(redispatchedT5.dispatchEpoch, 3);

    // 5. History inspection & immutable append-only rollback
    const historyBeforeRollback = fx.service.listSpecHistory(fx.workflow.id);
    assert.equal(historyBeforeRollback.length, 2);
    assert.equal(historyBeforeRollback[0]!.kind, 'amendment');
    assert.equal(historyBeforeRollback[1]!.kind, 'baseline');

    const rollback = fx.service.rollbackRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      targetAmendmentId: historyBeforeRollback[1]!.amendmentId,
      sessionId: fx.sessionId,
      reason: 'Restore original strict date baseline',
      approvedBy: {id: 'user-owner', name: 'Project Owner', kind: 'human'},
    });

    assert.equal(rollback.revertedToRevision, 1);
    assert.equal(rollback.revision, 3);
    assert.ok(
      rollback.gitSpecRefSha && /^[0-9a-f]{40}$/.test(rollback.gitSpecRefSha),
    );
    assert.notEqual(rollback.gitSpecRefSha, result.gitSpecRefSha);

    // Byte-exact restoration of every document, YAML depends_on, freeze digests, derivedTaskCards, and task statuses
    const filesAfterRollback = snapshotDiskFiles(fx.workspacePath, fx.changeId);
    assert.deepEqual(filesAfterRollback, filesBefore);
    assert.equal(gitExec(fx.workspacePath, ['status', '--porcelain']), '');
    const rolledBackWf = fx.service.getWorkflow(fx.workflow.id);
    assert.equal(rolledBackWf.status, 'frozen');
    assert.equal(rolledBackWf.integrity?.ok, true);
    assert.deepEqual(rolledBackWf.freezeManifest?.files, digestsBefore);
    assert.deepEqual(
      rolledBackWf.derivedTaskCards,
      fx.workflow.derivedTaskCards,
    );
    assert.equal(engStatus('eng-1.1.3').status, 'done');
    assert.equal(
      (
        JSON.parse(engStatus('eng-1.1.3').context_json) as {
          needsReverify?: boolean;
        }
      ).needsReverify,
      undefined,
    );
    assert.equal(orchStatus('1.1.3'), 'completed');
    assert.equal(
      fx.service.checkDispatchReadiness(fx.workspacePath, fx.changeId).ready,
      true,
    );

    // Immutable append-only audit trail: history grew from 2 to 3 in both SQLite and Git ref.
    const historyAfterRollback = fx.service.listSpecHistory(fx.workflow.id);
    assert.equal(historyAfterRollback.length, 3);
    assert.equal(historyAfterRollback[0]!.kind, 'revert');
    assert.match(historyAfterRollback[0]!.summary, /^revert-to-rev-1/);
    assert.equal(
      historyAfterRollback[0]!.revertedFromAmendmentId,
      historyBeforeRollback[1]!.amendmentId,
    );
    assert.equal(
      Number(gitExec(fx.workspacePath, ['rev-list', '--count', refName])),
      3,
    );
    gitExec(fx.workspacePath, ['fsck', '--strict']);
    assert.equal(gitExec(fx.workspacePath, ['rev-parse', 'HEAD']), headBefore);
  } finally {
    fx.cleanup();
  }
});

test('a nested folder without its own Git metadata never writes snapshot refs to its parent', () => {
  const parent = mkdtempSync(join(tmpdir(), 'hl-history-boundary-'));
  try {
    gitExec(parent, ['init', '-q']);
    const folder = join(parent, 'ordinary-folder');
    mkdirSync(folder);
    assert.equal(detectGitRepository(parent).isGitRepo, true);
    assert.equal(detectGitRepository(folder).isGitRepo, false);
  } finally {
    rmSync(parent, {recursive: true, force: true});
  }
});

test('Non-Git folder workspace: parity amendment, history listing, and immutable rollback with gitSpecRefSha=null', () => {
  const fx = createFrozenFixture({withGit: false});
  try {
    const filesBefore = snapshotDiskFiles(fx.workspacePath, fx.changeId);
    const digestsBefore = fx.service.getWorkflow(fx.workflow.id).freezeManifest!
      .files;

    const result = fx.service.applyRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      sessionId: fx.sessionId,
      summary: 'Allow partial year dates in non-Git folder project',
      modifiedReqIds: ['REQ-02'],
      patches: [
        {
          relPath: `docs/changes/${fx.changeId}/prd.md`,
          beforeExcerpt:
            '- REQ-02: WHEN parsing historical travel dates THE SYSTEM SHALL require exact YYYY-MM-DD dates.',
          afterExcerpt:
            '- REQ-02: WHEN parsing historical travel dates THE SYSTEM SHALL allow YYYY and YYYY-MM-DD dates.',
        },
        {
          relPath: `docs/changes/${fx.changeId}/spec.md`,
          beforeExcerpt:
            'Historical dates must match strict YYYY-MM-DD format without partial year fallback.',
          afterExcerpt:
            'Historical dates allow YYYY or YYYY-MM-DD format with precision metadata.',
        },
      ],
      approvedBy: {id: 'user-owner', name: 'Folder User', kind: 'human'},
    });

    assert.equal(result.gitSpecRefSha, null);
    assert.ok(result.elapsedMs < 500, `elapsedMs=${result.elapsedMs}ms`);
    assert.deepEqual([...result.invalidationPlan.greenCutoffTaskIds].sort(), [
      '1.1.1',
      '1.1.2',
      '1.1.4',
      '1.1.6',
    ]);
    assert.deepEqual([...result.invalidationPlan.pausedOnSpecTaskIds].sort(), [
      '1.1.3',
      '1.1.5',
    ]);
    assert.equal(fx.service.getWorkflow(fx.workflow.id).status, 'frozen');
    assert.equal(
      fx.service.checkDispatchReadiness(fx.workspacePath, fx.changeId).ready,
      true,
    );
    assert.equal(fx.fencing.currentEpoch('1.1.5'), 2);

    const history = fx.service.listSpecHistory(fx.workflow.id);
    assert.equal(history.length, 2);
    assert.equal(history[0]!.gitSpecRefSha, null);
    assert.equal(history[1]!.gitSpecRefSha, null);

    const rollback = fx.service.rollbackRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      targetRevision: 1,
      sessionId: fx.sessionId,
      approvedBy: {id: 'user-owner', name: 'Folder User', kind: 'human'},
    });
    assert.equal(rollback.gitSpecRefSha, null);
    assert.equal(rollback.revision, 3);
    assert.deepEqual(
      snapshotDiskFiles(fx.workspacePath, fx.changeId),
      filesBefore,
    );
    assert.deepEqual(
      fx.service.getWorkflow(fx.workflow.id).freezeManifest?.files,
      digestsBefore,
    );
    assert.equal(fx.service.listSpecHistory(fx.workflow.id).length, 3);
    assert.equal(fx.service.listSpecHistory(fx.workflow.id)[0]!.kind, 'revert');
  } finally {
    fx.cleanup();
  }
});

test('Scope cut (removedReqIds) cancels and archives abortedScopeCutTaskIds without touching green lanes', () => {
  const fx = createFrozenFixture({withGit: false});
  try {
    const d6 = fx.fencing.enqueueDispatch({
      taskId: '1.1.6',
      fileScope: ['src/export-manifest.ts'],
      specVersion: '1.0.0',
    });
    fx.fencing.markRunning(d6.dispatchId);

    const result = fx.service.applyRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      sessionId: fx.sessionId,
      summary: 'Descope export manifest requirement REQ-03',
      modifiedReqIds: [],
      removedReqIds: ['REQ-03'],
      patches: [
        {
          relPath: `docs/changes/${fx.changeId}/prd.md`,
          beforeExcerpt:
            '- REQ-03: WHEN exporting compiled entries THE SYSTEM SHALL produce deterministic JSON lines.',
          afterExcerpt:
            '- Descoped export requirement (archived from current milestone).',
        },
      ],
      approvedBy: {id: 'user-owner', name: 'Project Owner', kind: 'human'},
    });

    assert.deepEqual(
      [...result.invalidationPlan.abortedScopeCutTaskIds].sort(),
      ['1.1.4', '1.1.6'],
    );
    assert.deepEqual([...result.invalidationPlan.greenCutoffTaskIds].sort(), [
      '1.1.1',
      '1.1.2',
      '1.1.3',
      '1.1.5',
    ]);
    assert.equal(fx.fencing.currentEpoch('1.1.6'), 2);
    const engT6 = fx.db
      .prepare(
        'SELECT status, dispatch_status FROM v4_engineering_tasks WHERE id = ?',
      )
      .get('eng-1.1.6') as {status: string; dispatch_status: string};
    assert.equal(engT6.status, 'blocked');
    assert.equal(engT6.dispatch_status, 'cancelled');
    const archived = fx.db
      .prepare('SELECT task_id FROM v4_suite_archived_tasks WHERE task_id = ?')
      .get('eng-1.1.6') as {task_id?: string} | undefined;
    assert.equal(archived?.task_id, 'eng-1.1.6');
  } finally {
    fx.cleanup();
  }
});

test('Security & consistency negative cases throw VALIDATION_ERROR with zero dirty disk writes', () => {
  const fx = createFrozenFixture({withGit: true});
  try {
    const filesBefore = snapshotDiskFiles(fx.workspacePath, fx.changeId);
    const headBefore = gitExec(fx.workspacePath, ['rev-parse', 'HEAD']);

    const assertValidationRejected = (
      fn: () => unknown,
      label: string,
    ): void => {
      assert.throws(
        fn,
        err => err instanceof ForgeError && err.code === 'VALIDATION_ERROR',
        `Expected VALIDATION_ERROR for ${label}`,
      );
      assert.deepEqual(
        snapshotDiskFiles(fx.workspacePath, fx.changeId),
        filesBefore,
        `Disk must remain completely untouched after rejected ${label}`,
      );
      assert.equal(
        fx.service.listSpecHistory(fx.workflow.id).length,
        0,
        `No history snapshot should be created after rejected ${label}`,
      );
    };

    // 1. Path traversal via ..
    assertValidationRejected(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Attempt path traversal',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: '../../secret.md',
              beforeExcerpt: 'x',
              afterExcerpt: 'y',
            },
          ],
          approvedBy: {id: 'u', name: 'u', kind: 'human'},
        }),
      'relative traversal ../../secret.md',
    );

    // 2. Windows absolute drive path
    assertValidationRejected(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Attempt Windows drive path',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: 'C:\\Windows\\win.ini',
              beforeExcerpt: 'x',
              afterExcerpt: 'y',
            },
          ],
          approvedBy: {id: 'u', name: 'u', kind: 'human'},
        }),
      'Windows drive path',
    );

    // 3. Path escaping into sibling change package
    assertValidationRejected(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Attempt cross-change write',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: 'docs/changes/other-change/prd.md',
              beforeExcerpt: 'x',
              afterExcerpt: 'y',
            },
          ],
          approvedBy: {id: 'u', name: 'u', kind: 'human'},
        }),
      'cross-change package path',
    );

    // 4. beforeExcerpt zero matches
    assertValidationRejected(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Missing anchor',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: `docs/changes/${fx.changeId}/prd.md`,
              beforeExcerpt: 'NON_EXISTENT_ANCHOR_STRING',
              afterExcerpt: 'UPDATED',
            },
          ],
          approvedBy: {id: 'u', name: 'u', kind: 'human'},
        }),
      'zero anchor match',
    );

    // 5. beforeExcerpt ambiguous multiple matches ('THE SYSTEM SHALL' appears 3 times in prd.md)
    assertValidationRejected(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Ambiguous anchor',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: `docs/changes/${fx.changeId}/prd.md`,
              beforeExcerpt: 'THE SYSTEM SHALL',
              afterExcerpt: 'THE SYSTEM MUST',
            },
          ],
          approvedBy: {id: 'u', name: 'u', kind: 'human'},
        }),
      'multiple anchor matches',
    );

    // 6. Breaking REQ-ID consistency (untraced REQ-99 introduced in spec.md)
    assertValidationRejected(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Introduce untraced REQ-99',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: `docs/changes/${fx.changeId}/spec.md`,
              beforeExcerpt: '## REQ-02 Historical Date Format',
              afterExcerpt: '## REQ-99 Untraced Date Format',
            },
          ],
          approvedBy: {id: 'u', name: 'u', kind: 'human'},
        }),
      'untraced REQ-ID in spec.md',
    );

    // 7. Cross-change sibling REQ-ID collision caught by Tier-B consistency check
    const siblingDir = join(
      fx.workspacePath,
      'docs',
      'changes',
      'chg-sibling-active',
    );
    writeUtf8Lf(
      join(siblingDir, 'prd.md'),
      [
        '---',
        'id: chg-sibling-active-prd',
        'project: target-project',
        'type: prd',
        'version: 1.0.0',
        'status: frozen',
        'depends_on: []',
        'updated_at: 2026-12-23T08:00:00.000Z',
        '---',
        '',
        '- REQ-COLLISION-99: Owned by sibling change.',
        '',
      ].join('\n'),
    );
    assertValidationRejected(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Introduce colliding sibling REQ-ID',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: `docs/changes/${fx.changeId}/prd.md`,
              beforeExcerpt:
                '- REQ-02: WHEN parsing historical travel dates THE SYSTEM SHALL require exact YYYY-MM-DD dates.',
              afterExcerpt:
                '- REQ-02: WHEN parsing historical travel dates THE SYSTEM SHALL require exact YYYY-MM-DD dates (conflicts with REQ-COLLISION-99).',
            },
            {
              relPath: `docs/changes/${fx.changeId}/tasks.md`,
              beforeExcerpt: 'req:REQ-02 cp:cp-1.1.3',
              afterExcerpt: 'req:REQ-02,REQ-COLLISION-99 cp:cp-1.1.3',
            },
            {
              relPath: `docs/changes/${fx.changeId}/test.md`,
              beforeExcerpt:
                '- REQ-02: verify historical date parser & timeline index.',
              afterExcerpt:
                '- REQ-02, REQ-COLLISION-99: verify historical date parser & timeline index.',
            },
          ],
          approvedBy: {id: 'u', name: 'u', kind: 'human'},
        }),
      'sibling REQ-ID collision',
    );

    assert.equal(gitExec(fx.workspacePath, ['rev-parse', 'HEAD']), headBefore);

    // 8. Schema idempotency & chief tool contract rejects human spoofing while preserving exact indentation
    initV4Schema(fx.db);
    assert.throws(() =>
      chiefToolSchemas.spec_amend_runtime.parse({
        workflowId: 'wf-1',
        summary: 'Attempt spoofed human approval',
        modifiedReqIds: ['REQ-02'],
        patches: [
          {
            relPath: 'docs/changes/chg-1/tasks.md',
            beforeExcerpt: 'a',
            afterExcerpt: 'b',
          },
        ],
        approvedBy: {id: 'u1', name: 'Owner', kind: 'human'},
      }),
    );
    assert.throws(() =>
      chiefToolSchemas.spec_amend_rollback.parse({
        workflowId: 'wf-1',
        targetRevision: 1,
        approvedBy: {id: 'u1', name: 'Owner', kind: 'human'},
      }),
    );
    const parsedToolInput = chiefToolSchemas.spec_amend_runtime.parse({
      workflowId: 'wf-1',
      summary: 'Update date rule',
      modifiedReqIds: ['REQ-02'],
      patches: [
        {
          relPath: 'docs/changes/chg-1/tasks.md',
          beforeExcerpt: '  - 验收：旧条款',
          afterExcerpt: '  - 验收：新条款',
        },
      ],
    });
    assert.equal(parsedToolInput.patches[0]!.beforeExcerpt, '  - 验收：旧条款');
    assert.equal(parsedToolInput.patches[0]!.afterExcerpt, '  - 验收：新条款');
  } finally {
    fx.cleanup();
  }
});

test('P0-1: Chief agent tools force runtime agent identity and HTTP routes enforce sessionId ownership & approvedBy', async () => {
  const fx = createFrozenFixture({withGit: false});
  const otherWorkspace = mkdtempSync(join(tmpdir(), 'hl-other-ws-'));
  try {
    const now = '2026-12-23T08:00:00.000Z';
    const otherSessionId = 'sess-other-project';
    fx.db
      .prepare(
        `INSERT INTO v4_master_sessions (
          id, title, title_customized, mode, execution_mode, permission_mode,
          workspace_path, session_kind, hub_id, repo_id, stage,
          created_at, updated_at
        ) VALUES (?, 'Other Session', 0, 'team', 'local', 'full-access', ?, 'workspace', 'hub-2', 'repo-2', 'executing', ?, ?)`,
      )
      .run(otherSessionId, otherWorkspace, now, now);

    // Seed real human source post for chiefTools authorization check.
    fx.db
      .prepare(
        `INSERT INTO v4_collab_channels (id, session_id, slug, title, description, created_at)
         VALUES ('ch-1', ?, 'main', 'Main', 'Primary channel', ?)`,
      )
      .run(fx.sessionId, now);
    fx.db
      .prepare(
        `INSERT INTO v4_collab_posts (
          id, session_id, channel_id, parent_post_id, author_id, author_name, author_kind,
          author_avatar, author_color, model_label, content,
          attachments_json, mentions_json, reactions_json, thread_status,
          created_at, updated_at
        ) VALUES ('post-1', ?, 'ch-1', NULL, 'user-1', 'Owner', 'human', '', '#2563eb', 'human', 'apply amendment', '[]', '[]', '{}', 'open', ?, ?)`,
      )
      .run(fx.sessionId, now, now);

    const sessionsById = new Map([
      [
        fx.sessionId,
        {
          id: fx.sessionId,
          workspacePath: fx.workspacePath,
          repoId: 'repo-1',
          sessionKind: 'workspace',
        },
      ],
      [
        otherSessionId,
        {
          id: otherSessionId,
          workspacePath: otherWorkspace,
          repoId: 'repo-2',
          sessionKind: 'workspace',
        },
      ],
    ]);

    const storeStub = {
      db: fx.db,
      listRepositories: () => [
        {id: 'repo-1', localPath: fx.workspacePath},
        {id: 'repo-2', localPath: otherWorkspace},
      ],
      v4: {
        getSession: (id: string) => sessionsById.get(id) ?? null,
        getSessionOrThrow: (id: string) => {
          const found = sessionsById.get(id);
          if (!found) {
            throw new ForgeError('NOT_FOUND', `Session not found: ${id}`, 404);
          }
          return found;
        },
        listSessions: () => [...sessionsById.values()],
      },
    } as unknown as ForgeStore;

    const botWorkspaces = new BotWorkspaceStore(join(fx.rootDir, 'bots'));
    const masterStub = {
      specWorkflows: fx.service,
      botWorkspaces,
      chiefBenchmarkRepoIds: new Set<string>(),
      getStore: () => storeStub,
      withWorkspaceSuite: async () => false,
    } as unknown as MasterAgentEngine;

    const chiefTools = createChiefTools({
      master: masterStub,
      store: storeStub,
      runner: {} as never,
      worktrees: {} as never,
      dataDir: fx.rootDir,
    });

    const toolCtx = {
      sourceSessionId: fx.sessionId,
      sourcePostId: 'post-1',
      channelId: 'ch-1',
      language: 'zh-CN' as const,
      readOnly: false,
      authorizedRepoIds: ['repo-1'],
      botId: 'chief-supervisor',
    };

    // 1. Agent tool rejects forged kind='human'
    await assert.rejects(() =>
      chiefTools.execute(
        'spec_amend_runtime',
        {
          workflowId: fx.workflow.id,
          summary: 'Attempt human spoof via agent tool',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: `docs/changes/${fx.changeId}/spec.md`,
              beforeExcerpt:
                'Historical dates must match strict YYYY-MM-DD format without partial year fallback.',
              afterExcerpt: 'Historical dates allow YYYY fallback.',
            },
          ],
          approvedBy: {id: 'fake-human', name: 'Fake Human', kind: 'human'},
        },
        toolCtx,
      ),
    );

    // 2. Agent tool ignores model-supplied actor id/name and enforces runtime agent actor
    await chiefTools.execute(
      'spec_amend_runtime',
      {
        workflowId: fx.workflow.id,
        summary: 'Agent-approved partial date support',
        modifiedReqIds: ['REQ-02'],
        patches: [
          {
            relPath: `docs/changes/${fx.changeId}/spec.md`,
            beforeExcerpt:
              'Historical dates must match strict YYYY-MM-DD format without partial year fallback.',
            afterExcerpt: 'Historical dates allow YYYY or YYYY-MM-DD.',
          },
        ],
        approvedBy: {id: 'spoofed-id', name: 'Spoofed Name', kind: 'agent'},
      },
      toolCtx,
    );
    const historyAfterAgentAmend = fx.service.listSpecHistory(fx.workflow.id);
    assert.equal(historyAfterAgentAmend[0]!.authorKind, 'agent');
    assert.equal(historyAfterAgentAmend[0]!.authorId, 'chief-supervisor');

    // 3. Agent rollback also rejects kind='human' and forces runtime agent identity
    await assert.rejects(() =>
      chiefTools.execute(
        'spec_amend_rollback',
        {
          workflowId: fx.workflow.id,
          targetRevision: 1,
          approvedBy: {id: 'fake-human', name: 'Fake Human', kind: 'human'},
        },
        toolCtx,
      ),
    );
    await chiefTools.execute(
      'spec_amend_rollback',
      {
        workflowId: fx.workflow.id,
        targetRevision: 1,
        approvedBy: {id: 'spoofed-id', name: 'Spoofed Name', kind: 'agent'},
      },
      toolCtx,
    );
    const historyAfterAgentRollback = fx.service.listSpecHistory(
      fx.workflow.id,
    );
    assert.equal(historyAfterAgentRollback[0]!.kind, 'revert');
    assert.equal(historyAfterAgentRollback[0]!.authorKind, 'agent');
    assert.equal(historyAfterAgentRollback[0]!.authorId, 'chief-supervisor');

    // 4. HTTP route checks: GET /history & POST /rollback require valid owned sessionId
    const invokeRoute = async (
      method: 'GET' | 'POST',
      rawUrl: string,
      body?: Record<string, unknown>,
      headers: Record<string, string> = {},
    ) => {
      let statusCode = 0;
      let payload: unknown;
      const req = {method, headers} as unknown as IncomingMessage;
      const res = {} as ServerResponse;
      const handled = await handleV4Route(
        req,
        res,
        new URL(`http://127.0.0.1${rawUrl}`),
        masterStub,
        {
          sendJson: (_r, code, data) => {
            statusCode = code;
            payload = data;
          },
          readJsonBody: async () => body ?? {},
        },
      );
      return {handled, statusCode, payload};
    };

    // GET /history missing sessionId -> VALIDATION_ERROR
    await assert.rejects(
      () =>
        invokeRoute('GET', `/api/v4/spec-workflow/${fx.workflow.id}/history`),
      err => err instanceof ForgeError && err.code === 'VALIDATION_ERROR',
    );
    // GET /history cross-session -> POLICY_DENIED
    await assert.rejects(
      () =>
        invokeRoute(
          'GET',
          `/api/v4/spec-workflow/${fx.workflow.id}/history?sessionId=${otherSessionId}`,
        ),
      err => err instanceof ForgeError && err.code === 'POLICY_DENIED',
    );
    // GET /history authorized session -> 200
    const okHistory = await invokeRoute(
      'GET',
      `/api/v4/spec-workflow/${fx.workflow.id}/history?sessionId=${fx.sessionId}`,
    );
    assert.equal(okHistory.handled, true);
    assert.equal(okHistory.statusCode, 200);

    // POST /rollback missing sessionId -> VALIDATION_ERROR
    await assert.rejects(
      () =>
        invokeRoute(
          'POST',
          `/api/v4/spec-workflow/${fx.workflow.id}/rollback`,
          {
            targetRevision: 1,
            approvedBy: {id: 'u', name: 'Owner', kind: 'human'},
          },
        ),
      err => err instanceof ForgeError && err.code === 'VALIDATION_ERROR',
    );
    // POST /rollback cross-session -> POLICY_DENIED
    await assert.rejects(
      () =>
        invokeRoute(
          'POST',
          `/api/v4/spec-workflow/${fx.workflow.id}/rollback`,
          {
            sessionId: otherSessionId,
            targetRevision: 1,
            approvedBy: {id: 'u', name: 'Owner', kind: 'human'},
          },
        ),
      err => err instanceof ForgeError && err.code === 'POLICY_DENIED',
    );
    // POST /amend missing approvedBy -> VALIDATION_ERROR
    await assert.rejects(
      () =>
        invokeRoute('POST', `/api/v4/spec-workflow/${fx.workflow.id}/amend`, {
          sessionId: fx.sessionId,
          summary: 'Missing approvedBy',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: `docs/changes/${fx.changeId}/spec.md`,
              beforeExcerpt:
                'Historical dates must match strict YYYY-MM-DD format without partial year fallback.',
              afterExcerpt: 'Updated',
            },
          ],
        }),
      err => err instanceof ForgeError && err.code === 'VALIDATION_ERROR',
    );
  } finally {
    fx.cleanup();
    rmSync(otherWorkspace, {recursive: true, force: true});
  }
});

test('P1-2: CRLF frozen package stays intact with zero false drift after amending a single file', () => {
  const fx = createFrozenFixture({withGit: false});
  try {
    const relFiles = listChangePackageFiles(fx.workspacePath, fx.changeId);
    // Rewrite every change-package file with Windows CRLF and re-pin freezeManifest to real disk bytes.
    const crlfDigests: SpecFrozenFileDigest[] = [];
    for (const relPath of relFiles) {
      const absPath = join(fx.workspacePath, relPath);
      const lf = normalizeLfUtf8(readFileSync(absPath, 'utf8'));
      const crlf = lf.replace(/\n/g, '\r\n');
      writeFileSync(absPath, crlf, 'utf8');
      const diskRaw = readFileSync(absPath, 'utf8');
      assert.ok(diskRaw.includes('\r\n'));
      crlfDigests.push({
        relPath,
        sha256: createHash('sha256').update(diskRaw, 'utf8').digest('hex'),
        bytes: Buffer.byteLength(diskRaw, 'utf8'),
      });
    }
    const existingWf = fx.service.getWorkflow(fx.workflow.id);
    fx.service.store.save({
      ...existingWf,
      freezeManifest: {
        ...existingWf.freezeManifest!,
        files: crlfDigests,
      },
    });
    assert.equal(
      fx.service.checkDispatchReadiness(fx.workspacePath, fx.changeId).ready,
      true,
    );

    // Amend only test.md (leaving proposal.md, prd.md, design.md, spec.md, tasks.md, and Task-*.md untouched on disk with CRLF+BOM).
    const result = fx.service.applyRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      sessionId: fx.sessionId,
      summary:
        'Clarify REQ-02 test expectation without touching other CRLF docs',
      modifiedReqIds: ['REQ-02'],
      patches: [
        {
          relPath: `docs/changes/${fx.changeId}/test.md`,
          beforeExcerpt:
            '- REQ-02: verify historical date parser & timeline index.',
          afterExcerpt:
            '- REQ-02: verify flexible historical date parser & timeline index.',
        },
      ],
      approvedBy: {id: 'user-owner', name: 'Owner', kind: 'human'},
    });

    assert.ok(
      result.updatedFiles.includes(`docs/changes/${fx.changeId}/test.md`),
    );
    const postAmendWf = fx.service.getWorkflow(fx.workflow.id);
    assert.equal(postAmendWf.status, 'frozen');
    assert.equal(
      postAmendWf.integrity?.ok,
      true,
      postAmendWf.integrity?.summary ?? '',
    );
    assert.deepEqual(postAmendWf.integrity?.missingFiles, []);
    assert.deepEqual(postAmendWf.integrity?.modifiedFiles, []);
    const readiness = fx.service.checkDispatchReadiness(
      fx.workspacePath,
      fx.changeId,
    );
    assert.equal(readiness.ready, true, readiness.reason);
  } finally {
    fx.cleanup();
  }
});

test('P1-3: Rollback preserves restored files under Windows case-only path differences (specs/auth/spec.md vs specs/Auth/spec.md)', () => {
  const fx = createFrozenFixture({withGit: false});
  try {
    // Convert change package to modular specs/auth/spec.md (removing single-file spec.md to keep spec ref unambiguous).
    const topSpecAbs = join(
      fx.workspacePath,
      `docs/changes/${fx.changeId}/spec.md`,
    );
    const originalSpec = readFileSync(topSpecAbs, 'utf8');
    rmSync(topSpecAbs, {force: true});
    const lowerRel = `docs/changes/${fx.changeId}/specs/auth/spec.md`;
    const authSpecContent = normalizeLfUtf8(
      originalSpec.replace(
        'Normalize archive title and folio reference.',
        'Baseline auth rule v1.',
      ),
    );
    writeUtf8Lf(join(fx.workspacePath, lowerRel), authSpecContent);

    const allRel = listChangePackageFiles(fx.workspacePath, fx.changeId);
    const digests: SpecFrozenFileDigest[] = allRel.map(relPath => {
      const raw = readFileSync(join(fx.workspacePath, relPath), 'utf8');
      return {
        relPath,
        sha256: createHash('sha256').update(raw, 'utf8').digest('hex'),
        bytes: Buffer.byteLength(raw, 'utf8'),
      };
    });
    const wf = fx.service.getWorkflow(fx.workflow.id);
    fx.service.store.save({
      ...wf,
      generatedFiles: allRel,
      freezeManifest: {...wf.freezeManifest!, files: digests},
    });
    assert.equal(
      fx.service.checkDispatchReadiness(fx.workspacePath, fx.changeId).ready,
      true,
    );

    // Amend auth spec so baseline snapshot (rev 1) captures docs/changes/<id>/specs/auth/spec.md.
    fx.service.applyRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      sessionId: fx.sessionId,
      summary: 'Update auth sub-spec rule',
      modifiedReqIds: ['REQ-01'],
      patches: [
        {
          relPath: lowerRel,
          beforeExcerpt: 'Baseline auth rule v1.',
          afterExcerpt: 'Amended auth rule v2.',
        },
      ],
      approvedBy: {id: 'user-owner', name: 'Owner', kind: 'human'},
    });

    // Rename specs/auth -> specs/Auth on disk (on Windows via two-step rename) so disk listing reports different case.
    const authDirLower = join(
      fx.workspacePath,
      'docs',
      'changes',
      fx.changeId,
      'specs',
      'auth',
    );
    const authDirTemp = join(
      fx.workspacePath,
      'docs',
      'changes',
      fx.changeId,
      'specs',
      'auth-tmp-case',
    );
    const authDirUpper = join(
      fx.workspacePath,
      'docs',
      'changes',
      fx.changeId,
      'specs',
      'Auth',
    );
    rmSync(authDirTemp, {recursive: true, force: true});
    execFileSync('node', [
      '-e',
      "const fs=require('node:fs'); fs.renameSync(process.argv[1], process.argv[2]); fs.renameSync(process.argv[2], process.argv[3]);",
      authDirLower,
      authDirTemp,
      authDirUpper,
    ]);

    fx.service.rollbackRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      targetRevision: 1,
      sessionId: fx.sessionId,
      approvedBy: {id: 'user-owner', name: 'Owner', kind: 'human'},
    });

    assert.equal(existsSync(join(fx.workspacePath, lowerRel)), true);
    const restoredContent = normalizeLfUtf8(
      readFileSync(join(fx.workspacePath, lowerRel), 'utf8'),
    );
    assert.equal(restoredContent, authSpecContent);
  } finally {
    fx.cleanup();
  }
});

test('P1-4 / P1-5 / P2-7: Invalid sessionId writes zero orphan Git ref, disk rolls back on save failure, corrupted ref fails loudly, stale lock recovers, whitespace path rejected', () => {
  const fx = createFrozenFixture({withGit: true});
  try {
    const refName = specHistoryRefName(fx.changeId);
    const filesBefore = snapshotDiskFiles(fx.workspacePath, fx.changeId);

    // 1. Invalid sessionId must fail BEFORE touching Git objects or creating refs/harnessless/spec-history/<changeId>.
    assert.throws(
      () =>
        captureSpecHistorySnapshot({
          db: fx.db,
          workspacePath: fx.workspacePath,
          workflowId: fx.workflow.id,
          sessionId: 'non-existent-session-xyz',
          changeId: fx.changeId,
          amendmentId: 'amend-orphan-check',
          kind: 'amendment',
          summary: 'Must not create orphan git ref',
          specVersion: '1.0.1',
          docRelPaths: [`docs/changes/${fx.changeId}/prd.md`],
          affectedReqIds: ['REQ-02'],
          invalidationPlan: null,
          freezeManifest: fx.workflow.freezeManifest,
          files: filesBefore,
          approvedBy: {id: 'u', name: 'Owner', kind: 'human'},
        }),
      err => err instanceof ForgeError && err.code === 'VALIDATION_ERROR',
    );
    assert.throws(() =>
      gitExec(fx.workspacePath, ['rev-parse', '--verify', refName]),
    );

    // 2. Leading/trailing whitespace in relPath is rejected with VALIDATION_ERROR.
    assert.throws(
      () =>
        fx.service.applyRuntimeSpecAmendment({
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          summary: 'Trailing whitespace path',
          modifiedReqIds: ['REQ-02'],
          patches: [
            {
              relPath: `docs/changes/${fx.changeId}/prd.md `,
              beforeExcerpt: 'REQ-02',
              afterExcerpt: 'REQ-02 ',
            },
          ],
          approvedBy: {id: 'u', name: 'Owner', kind: 'human'},
        }),
      err => err instanceof ForgeError && err.code === 'VALIDATION_ERROR',
    );

    // 3. Disk backup rollback on post-write failure (simulated saveWorkflow crash).
    assert.throws(
      () =>
        applyRuntimeSpecAmendmentCore(
          {
            db: fx.db,
            getWorkflow: id => fx.service.getWorkflow(id),
            saveWorkflow: () => {
              throw new Error('SIMULATED_SAVE_FAILURE');
            },
          },
          {
            workflowId: fx.workflow.id,
            sessionId: fx.sessionId,
            summary: 'Trigger disk rollback on save crash',
            modifiedReqIds: ['REQ-02'],
            patches: [
              {
                relPath: `docs/changes/${fx.changeId}/spec.md`,
                beforeExcerpt:
                  'Historical dates must match strict YYYY-MM-DD format without partial year fallback.',
                afterExcerpt: 'Transient modified text.',
              },
            ],
            approvedBy: {id: 'u', name: 'Owner', kind: 'human'},
          },
        ),
      /SIMULATED_SAVE_FAILURE/,
    );
    assert.deepEqual(
      snapshotDiskFiles(fx.workspacePath, fx.changeId),
      filesBefore,
      'Disk files must be restored byte-for-byte after post-write failure',
    );

    // 4. Stale .lock file (>30s old) is automatically cleaned and snapshot succeeds.
    const refAbsPath = join(fx.workspacePath, '.git', ...refName.split('/'));
    const lockAbsPath = `${refAbsPath}.lock`;
    mkdirSync(dirname(lockAbsPath), {recursive: true});
    writeFileSync(lockAbsPath, 'stale-lock\n', 'utf8');
    const past = new Date(Date.now() - 60_000);
    utimesSync(lockAbsPath, past, past);
    const snapAfterStale = captureSpecHistorySnapshot({
      db: fx.db,
      workspacePath: fx.workspacePath,
      workflowId: fx.workflow.id,
      sessionId: fx.sessionId,
      changeId: fx.changeId,
      amendmentId: 'amend-after-stale-lock',
      kind: 'amendment',
      summary: 'Recovers from stale lock',
      specVersion: '1.0.1',
      docRelPaths: [`docs/changes/${fx.changeId}/prd.md`],
      affectedReqIds: ['REQ-02'],
      invalidationPlan: null,
      freezeManifest: fx.workflow.freezeManifest,
      files: filesBefore,
      approvedBy: {id: 'u', name: 'Owner', kind: 'human'},
    });
    assert.ok(snapAfterStale.entry.gitSpecRefSha);
    assert.equal(existsSync(lockAbsPath), false);

    // 5. Corrupted loose ref file throws explicit CONFLICT rather than falling back silently.
    writeFileSync(refAbsPath, 'not-a-valid-sha\n', 'utf8');
    assert.throws(
      () =>
        captureSpecHistorySnapshot({
          db: fx.db,
          workspacePath: fx.workspacePath,
          workflowId: fx.workflow.id,
          sessionId: fx.sessionId,
          changeId: fx.changeId,
          amendmentId: 'amend-corrupt-ref',
          kind: 'amendment',
          summary: 'Should fail on corrupted loose ref',
          specVersion: '1.0.2',
          docRelPaths: [`docs/changes/${fx.changeId}/prd.md`],
          affectedReqIds: ['REQ-02'],
          invalidationPlan: null,
          freezeManifest: fx.workflow.freezeManifest,
          files: filesBefore,
          approvedBy: {id: 'u', name: 'Owner', kind: 'human'},
        }),
      err => err instanceof ForgeError && err.code === 'CONFLICT',
    );
  } finally {
    fx.cleanup();
  }
});

test('P2-6: Rollback after scope cut unarchives tasks and restores v4_engineering_tasks, orch_tasks, and derivedTaskCards to match tasks.md', () => {
  const fx = createFrozenFixture({withGit: false});
  try {
    const baselineDerived = {...fx.workflow.derivedTaskCards};

    fx.service.applyRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      sessionId: fx.sessionId,
      summary: 'Temporarily descope REQ-03',
      modifiedReqIds: [],
      removedReqIds: ['REQ-03'],
      patches: [
        {
          relPath: `docs/changes/${fx.changeId}/prd.md`,
          beforeExcerpt:
            '- REQ-03: WHEN exporting compiled entries THE SYSTEM SHALL produce deterministic JSON lines.',
          afterExcerpt: '- Descoped REQ-03 temporarily.',
        },
      ],
      approvedBy: {id: 'user-owner', name: 'Owner', kind: 'human'},
    });

    const eng114Before = fx.db
      .prepare('SELECT status FROM v4_engineering_tasks WHERE id = ?')
      .get('eng-1.1.4') as {status: string};
    assert.equal(eng114Before.status, 'blocked');
    assert.ok(
      fx.db
        .prepare(
          'SELECT task_id FROM v4_suite_archived_tasks WHERE task_id = ?',
        )
        .get('eng-1.1.4'),
    );

    fx.service.rollbackRuntimeSpecAmendment({
      workflowId: fx.workflow.id,
      targetRevision: 1,
      sessionId: fx.sessionId,
      approvedBy: {id: 'user-owner', name: 'Owner', kind: 'human'},
    });

    const eng114After = fx.db
      .prepare(
        'SELECT status, dispatch_status FROM v4_engineering_tasks WHERE id = ?',
      )
      .get('eng-1.1.4') as {status: string; dispatch_status: string};
    const eng116After = fx.db
      .prepare(
        'SELECT status, dispatch_status FROM v4_engineering_tasks WHERE id = ?',
      )
      .get('eng-1.1.6') as {status: string; dispatch_status: string};
    const orch114After = fx.db
      .prepare('SELECT status FROM orch_tasks WHERE id = ?')
      .get('1.1.4') as {status: string};
    const orch116After = fx.db
      .prepare('SELECT status FROM orch_tasks WHERE id = ?')
      .get('1.1.6') as {status: string};

    // 1.1.4 was [x] in restored tasks.md -> done/completed; 1.1.6 was [ ] -> open/ready; both unarchived.
    assert.equal(eng114After.status, 'done');
    assert.equal(eng114After.dispatch_status, 'succeeded');
    assert.equal(eng116After.status, 'open');
    assert.equal(eng116After.dispatch_status, 'idle');
    assert.equal(orch114After.status, 'completed');
    assert.equal(orch116After.status, 'ready');
    assert.equal(
      fx.db
        .prepare(
          'SELECT task_id FROM v4_suite_archived_tasks WHERE task_id = ?',
        )
        .get('eng-1.1.4'),
      undefined,
    );
    assert.equal(
      fx.db
        .prepare(
          'SELECT task_id FROM v4_suite_archived_tasks WHERE task_id = ?',
        )
        .get('eng-1.1.6'),
      undefined,
    );
    assert.deepEqual(
      fx.service.getWorkflow(fx.workflow.id).derivedTaskCards,
      baselineDerived,
    );
  } finally {
    fx.cleanup();
  }
});
