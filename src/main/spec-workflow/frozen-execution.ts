import {workflowTestPlan} from '../verification/testing/bot-verification.ts';
import {workerObligations} from './requirement-trace.ts';
import {
  hasExecutionReceipt,
  localExecutionIdentity,
  workerExecutionIdentity,
} from '../verification/independent-review.ts';
import {readFileSync, realpathSync} from 'node:fs';
import type {DatabaseSync} from 'node:sqlite';
import {join, relative} from 'node:path';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import {frozenDispatch} from '../orchestration/coding-budget.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {sha256Text, sha256Canonical} from '../core/canonical-json.ts';
import {scopesOverlap} from '../core/glob-scope.ts';
import {
  parseTasksMarkdown,
  type ParsedTaskMdItem,
  taskCardFile,
} from '../orchestration/spec-task-graph.ts';
import {fixedLoopbackPort} from './static-entry-verification.ts';
import {
  codingScopeConflict,
  initialTask,
  inheritedTests,
  regressionMigration,
  taskDependencies,
  frozenPythonModule,
  initialVerification,
  frozenTestFiles,
  nodeTestFiles,
  orderedNodeTestOwners,
} from './initial-verification.ts';
import {compactDataBuild, compactInspectionTask} from './compact-acceptance.ts';
import {dependencySource, isSafeRelativeFilePath} from './scoped-file-path.ts';
import {projectFilesCurrent} from './local-task-files.ts';
import {taskContractLines} from './inline-contracts.ts';

export function earlierFrozenWork(
  db: DatabaseSync,
  project: string,
  workflow: string,
  frozenAt: string,
) {
  if (
    db
      .prepare(
        "SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('orch_coding_budget','chief_thread_events')",
      )
      .get()?.n !== 2
  )
    return [];
  // The engineering card can still say "idle" when the native thread already spent a dispatch.
  return db
    .prepare(
      `SELECT b.card, b.dispatch, c.id, c.bot_id, c.session_id, c.channel_id, c.base_commit,
      c.worktree_path, c.scope_json, d.status, b.failure,
      json_extract(e.data_json,'$.code') code,
      c.operation IS NOT NULL OR c.status NOT IN ('ready','failed','completed','archived')
        OR d.status NOT IN ('failed','completed') OR d.capability_revoked_at IS NULL
        OR d.completed_at IS NULL OR EXISTS (
          SELECT 1 FROM chief_threads other JOIN chief_thread_events link ON link.thread_id=other.id
          WHERE other.repo_id=b.project AND other.id<>c.id AND link.kind='frozen-task-binding'
            AND json_extract(link.data_json,'$.workflowId')=b.workflow
            AND json_extract(link.data_json,'$.taskId')=b.card
            AND (other.operation IS NOT NULL OR other.status IN ('running','queued','starting','paused')
              OR other.dispatch_id IS NOT NULL)
        ) AS active
    FROM orch_coding_budget b
    JOIN chief_threads c ON c.dispatch_id=b.dispatch AND c.orca_task_id=b.task
      AND c.repo_id=b.project AND c.bot_id=b.owner AND c.session_id=c.source_session_id
    JOIN orch_dispatches d ON d.id=b.dispatch AND d.task_id=b.task
    JOIN orch_runs r ON r.id=d.run_id AND r.session_id=c.session_id
    JOIN chief_thread_events e ON e.id=(SELECT max(id) FROM chief_thread_events
      WHERE thread_id=c.id AND kind='frozen-task-binding')
    WHERE b.project=? AND b.workflow=?
      AND json_extract(e.data_json,'$.workflowId')=b.workflow
      AND json_extract(e.data_json,'$.taskId')=b.card
      AND json_extract(e.data_json,'$.frozenAt') < ?
    ORDER BY e.id DESC`,
    )
    .all(project, workflow, frozenAt);
}

export function staleTaskBindings(
  db: DatabaseSync,
  wf: RequirementSpecWorkflow,
) {
  if (!wf.repoId || !wf.taskBindings?.length || !wf.freezeManifest) return [];
  return earlierFrozenWork(
    db,
    wf.repoId,
    wf.id,
    wf.freezeManifest.frozenAt,
  ).filter(p =>
    wf.taskBindings?.some(b => b.taskId === p.card && b.code === p.code),
  );
}

export function frozenVisualCards(wf: RequirementSpecWorkflow) {
  const manifest = wf.freezeManifest;
  if (
    !manifest ||
    manifest.files.some(
      f =>
        f.relPath.toLowerCase() ===
        (manifest.changeDir + '/verification.md').toLowerCase(),
    )
  )
    return;
  return new Set(
    wf.taskBindings
      ?.filter(
        b =>
          b.frozenAt === manifest.frozenAt &&
          wf.handedOffTaskIds.includes(b.taskId),
      )
      .map(b => b.code),
  );
}

export function scopedTestCases(
  suites: ReturnType<typeof workflowTestPlan>['suites'],
  command: string,
  scope: readonly string[],
  binding?: {
    rows: readonly ParsedTaskMdItem[];
    task: ParsedTaskMdItem;
    criteria: ReturnType<typeof workflowTestPlan>['criteria'];
  },
) {
  const files = frozenTestFiles(command);
  const casesFor = (
    file: string | undefined,
    cases: Readonly<Record<string, string>>,
  ): {
    acceptanceCases: Readonly<Record<string, string>>;
    sharedSuite?: {writers: string[]; assigned: string[]};
  } => {
    const full = {acceptanceCases: cases};
    if (!binding || !file) return full;
    const owners = orderedNodeTestOwners(file, binding.rows);
    if (!owners || binding.task.verifyCommand !== command) return full;
    const through = owners.indexOf(binding.task);
    if (through < 0) return full;
    const included: [string, string][] = [];
    const assigned = new Set<number>();
    const own: string[] = [];
    for (const [id, title] of Object.entries(cases)) {
      const criterion = binding.criteria.find(c => c.id === id);
      const index = owners.findIndex(
        owner =>
          owner.id === criterion?.taskId &&
          owner.reqIds.includes(criterion.requirementId),
      );
      if (index < 0) return full;
      assigned.add(index);
      if (index === through) own.push(id);
      if (index <= through) included.push([id, title]);
    }
    // Only the author's title checklist is staged. The frozen suite is always run in full.
    if (assigned.size !== owners.length) return full;
    return {
      acceptanceCases: Object.fromEntries(included),
      sharedSuite: {writers: owners.map(task => task.id), assigned: own},
    };
  };
  return [...suites].flatMap(([key, suite]) => {
    if (
      !['node', 'playwright', 'pytest'].includes(suite.framework) ||
      !suite.files.length ||
      !suite.files.every(
        file => scope.includes(file) && files.includes(file),
      ) ||
      !Object.keys(suite.acceptanceCases).length
    )
      return [];
    const selected = casesFor(
      suite.framework === 'node' && suite.files.length === 1
        ? suite.files[0]
        : undefined,
      suite.acceptanceCases,
    );
    const conditions = binding?.criteria.filter(
      c =>
        c.taskId === binding.task.id &&
        binding.task.reqIds.includes(c.requirementId) &&
        Object.hasOwn(selected.acceptanceCases, c.id),
    );
    return [
      {
        key,
        files: suite.files,
        ...selected,
        ...(conditions?.length && {
          conditions: Object.fromEntries(
            conditions.map(c => [c.id, c.condition]),
          ),
        }),
      },
    ];
  });
}

function splitMarkdownSections(content: string): {
  readonly frontmatter: string;
  readonly sections: readonly string[];
} {
  let body = content;
  let frontmatter = '';
  const fm = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(content);
  if (fm) {
    frontmatter = fm[0];
    body = content.slice(fm[0].length);
  }
  const sections: string[] = [];
  let current: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^#{1,4}\s/.test(line) && current.length > 0) {
      sections.push(current.join('\n'));
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) sections.push(current.join('\n'));
  return {frontmatter, sections};
}

interface CompactTaskDescriptor {
  readonly id: string;
  readonly reqIds: readonly string[];
  readonly scope?: readonly string[];
  readonly inputs?: readonly string[];
  readonly verifyCommand?: string | null;
}

function compactTaskDocument(
  name: string,
  content: string,
  task: CompactTaskDescriptor,
  changeDir: string,
  maxBytes: number,
  priority: ReadonlySet<string> | undefined,
): string {
  if (Buffer.byteLength(content) <= maxBytes) return content;
  const {frontmatter, sections} = splitMarkdownSections(content);
  const terms = new Set<string>();
  terms.add(task.id);
  for (const req of task.reqIds) if (req.trim()) terms.add(req.trim());
  for (const file of [...(task.scope ?? []), ...(task.inputs ?? [])]) {
    if (!file) continue;
    terms.add(file);
    const base = file.split('/').at(-1);
    if (base && base.length >= 4) {
      terms.add(base);
      const stem = base.replace(/\.[^.]+$/, '');
      if (stem.length >= 4) terms.add(stem);
    }
  }
  const needles = [...terms].filter(t => t.length >= 3);
  const matched: string[] = [];
  const headings: string[] = [];
  for (const sec of sections) {
    const firstLine = sec.split('\n', 1)[0] ?? '';
    if (/^#{1,4}\s/.test(firstLine)) headings.push(firstLine);
    if (
      needles.some(needle => sec.includes(needle)) ||
      (name === 'test.md' &&
        (sec.includes('<!-- harnessless:acceptance') ||
          (task.verifyCommand && sec.includes(task.verifyCommand))))
    ) {
      matched.push(sec);
    }
  }
  const header =
    `[Compacted for Task ${task.id}; full read-only document on disk at ${changeDir}/${name}]\n` +
    (priority?.size
      ? 'Interface excerpts:\n' + [...priority].join('\n') + '\n\n'
      : '') +
    frontmatter +
    (headings.length
      ? `Outline:\n${headings.slice(0, 40).join('\n')}\n\n`
      : '');
  let result = '';
  let remaining = maxBytes;
  const pool = matched.length ? matched : sections.slice(0, 3);
  const body = pool.map(block =>
    priority
      ? block
          .split('\n')
          .filter(line => !priority.has(line))
          .join('\n')
      : block,
  );
  for (const chunk of [header, ...body.map(block => block + '\n\n')]) {
    const bytes = Buffer.byteLength(chunk);
    if (bytes <= remaining) {
      result += chunk;
      remaining -= bytes;
    } else {
      const marker = '\n...[truncated]\n';
      const space = remaining - Buffer.byteLength(marker);
      if (space >= 0)
        result +=
          new TextDecoder().decode(Buffer.from(chunk).subarray(0, space), {
            stream: true,
          }) + marker;
      break;
    }
  }
  return result;
}

function compactFrozenDocuments(
  qa: string,
  documents: readonly {readonly name: string; readonly content: string}[],
  task: CompactTaskDescriptor,
  changeDir: string,
  contracts: ReadonlyMap<string, ReadonlySet<string>>,
): readonly {readonly name: string; readonly content: string}[] {
  const all = [{name: 'test.md', content: qa}, ...documents];
  const totalBytes = all.reduce(
    (sum, doc) => sum + Buffer.byteLength(doc.content),
    0,
  );
  if (totalBytes <= 32_000) return all;
  return all.map(doc => ({
    name: doc.name,
    content: compactTaskDocument(
      doc.name,
      doc.content,
      task,
      changeDir,
      doc.name === 'prd.md' ? 5_000 : 9_000,
      contracts.get(doc.name),
    ),
  }));
}

const MATERIALIZED_OUTPUT_PATH =
  /^(?:data|web\/data|assets|indexes|audit\/results|checkpoints|dist|build)\/.+\.(?:txt|tsv|csv|json|js|mjs|css|html?|svg)$/i;

export function parseMaterializedOutputs(
  cardText: string,
  scope: readonly string[] = [],
): readonly string[] {
  if (!cardText) return [];
  const scopeSet = new Set(scope.map(file => file.toLowerCase()));
  const found: string[] = [];
  const seen = new Set<string>();
  const clauses = cardText.matchAll(
    /(?:(?:逐一)?落盘目标|materialized?\s+outputs?)\s*[:：]?\s*([^；。\r\n]+)/gi,
  );
  for (const match of clauses) {
    const clause = match[1] ?? '';
    for (const token of clause.matchAll(/`([^`]+)`/g)) {
      const file = token[1]?.trim() ?? '';
      const lower = file.toLowerCase();
      if (
        !file ||
        seen.has(lower) ||
        scopeSet.has(lower) ||
        !isSafeRelativeFilePath(file) ||
        !MATERIALIZED_OUTPUT_PATH.test(file)
      )
        continue;
      seen.add(lower);
      found.push(file);
    }
  }
  return found;
}

export function frozenExecution(
  wf: RequirementSpecWorkflow,
  taskId: string,
  scope: readonly string[],
  registeredCommand = '',
) {
  const manifest = wf.freezeManifest;
  const binding = wf.taskBindings?.find(b => b.taskId === taskId);
  if (
    !manifest ||
    manifest.sourceDigest !== wf.userInput?.digest ||
    !wf.integrity?.ok ||
    !binding ||
    binding.frozenAt !== manifest.frozenAt ||
    !wf.handedOffTaskIds.includes(taskId)
  )
    throw Error('No current frozen task binding.');
  const root = realpathSync(wf.workspacePath);
  const read = (name: string) => {
    const file = manifest.changeDir + '/' + name;
    const expected = manifest.files.find(f => f.relPath === file);
    if (!expected) return '';
    if (!isSafeRelativeFilePath(file)) throw Error('Invalid frozen path');
    const path = join(root, file);
    if (relative(path, realpathSync(path))) throw Error('Linked frozen path');
    const text = readFileSync(path, 'utf8');
    if (sha256Text(text) !== expected.sha256)
      throw Error('Frozen input changed: ' + file);
    return text;
  };
  const markdown = read('tasks.md');
  const parsed = parseTasksMarkdown(
    markdown,
    wf.changeId,
    frozenVisualCards(wf),
  );
  const rows = parsed.tasks.filter(t => !t.parentId);
  const task = rows.find(t => t.id === binding.code);
  if (
    parsed.errors.length ||
    !task?.scope ||
    scope.length !== task.scope.length ||
    new Set(scope).size !== scope.length ||
    !scope.every(p => task.scope?.includes(p))
  )
    throw Error('Frozen task scope mismatch.');
  const card = read(taskCardFile(task.id, task.specFile));
  const qa = read('test.md');
  const finalInspectionTaskId =
    wf.triage?.tier === 'T1' &&
    wf.userInput &&
    rows.every(row =>
      wf.taskBindings?.some(
        b =>
          b.code === row.id &&
          b.frozenAt === manifest.frozenAt &&
          wf.handedOffTaskIds.includes(b.taskId),
      ),
    )
      ? compactInspectionTask(
          rows,
          row =>
            row === task ? card : read(taskCardFile(row.id, row.specFile)),
          qa,
        )
      : undefined;
  const first = initialTask(rows);
  const entryCard =
    first === task
      ? card
      : first
        ? read(taskCardFile(first.id, first.specFile))
        : '';
  const proposed = first?.scope
    ? initialVerification(markdown, first.scope, entryCard, qa)
    : undefined;
  const hasOtherCommand =
    isConfiguredVerifyCommand(registeredCommand) &&
    registeredCommand.trim() !== proposed?.command;
  const entry = !proposed?.scripts && hasOtherCommand ? undefined : proposed;
  const initial = first === task ? entry : undefined;
  const command = task.verifyCommand ?? initial?.command ?? '';
  const dataBuild =
    entry &&
    !initial &&
    wf.triage?.tier === 'T1' &&
    !wf.triage.requiresHumanSignOff &&
    wf.userInput &&
    wf.humanConfirmed &&
    card.includes(command) &&
    qa.includes(command)
      ? compactDataBuild(task, rows)
      : undefined;
  if (entry && task.generated?.length && !dataBuild)
    throw Error('冻结卡的生成范围或构建与独立测试命令不一致：' + task.id);
  const tests = frozenTestFiles(dataBuild?.test ?? command);
  const dependencies = taskDependencies(task, rows);
  const dependents = rows.filter(row => row.deps.includes(task.id));
  const migration =
    entry &&
    card.includes(command) &&
    qa.includes(command) &&
    command.startsWith(entry.command + ' && ')
      ? regressionMigration(task, rows, dependencies)
      : undefined;
  const inheritedSuite =
    !!entry &&
    inheritedTests(command, scope, rows, dependencies) &&
    command
      .split(' && ')
      .every(step => card.includes(step) && qa.includes(step));
  const taskTest =
    inheritedSuite ||
    migration ||
    (tests.length && tests.every(file => scope.includes(file)))
      ? command
      : /^npm(?:\.cmd)? test$/.test(command) &&
          entry?.scripts?.test &&
          nodeTestFiles(entry.scripts.test).some(file => scope.includes(file))
        ? entry.scripts.test
        : undefined;
  if (entry && !taskTest && !(entry.http && command === 'npm start'))
    throw Error(
      '冻结卡缺少可执行的独立测试，需按原契约验收：' + task.id + ' ' + command,
    );
  const documents = manifest.files.flatMap(f => {
    const name = f.relPath.slice(manifest.changeDir.length + 1);
    return /^(?:design\.md|prd\.md|(?:specs\/[\w-]+\/)?spec\.md)$/.test(name)
      ? [{name, content: read(name)}]
      : [];
  });
  const fingerprint = sha256Canonical([
    manifest.frozenAt,
    ...(manifest.sourceDigest ? [manifest.sourceDigest] : []),
    manifest.files.filter(
      f =>
        !f.relPath.endsWith('/tasks.md') && !f.relPath.endsWith('/evidence.md'),
    ),
    markdown.replace(/^(\s*-\s*\[)[xX]\]/gm, '$1 ]'),
  ]);
  const prd = documents.find(d => d.name === 'prd.md');
  const {narrative, ...userRequirements} = workerObligations(
    wf,
    prd?.content ?? '',
    task.reqIds,
  ) ?? {narrative: undefined};
  if (prd && narrative !== undefined) prd.content = narrative;
  const testsPlan =
    wf.userInput && wf.acceptancePlan
      ? workflowTestPlan(wf, wf.userInput.sessionId)
      : undefined;
  const materializedOutputs = parseMaterializedOutputs(card, task.scope);
  const upstream = new Map(rows.map(row => [row.id, row.scope]));
  const contracts = taskContractLines(
    documents,
    card,
    [...scope, ...(task.inputs ?? [])],
    new Set(
      [...dependencies]
        .flatMap(id => upstream.get(id) ?? [])
        .filter(file => dependencySource(file, task.inputs)),
    ),
  );
  const rowMaterializedOutputs: Record<string, readonly string[]> = {};
  for (const row of rows) {
    if (!row.generated?.length) continue;
    const rowCard =
      row === task ? card : read(taskCardFile(row.id, row.specFile));
    const extra = parseMaterializedOutputs(rowCard, row.scope);
    if (extra.length) rowMaterializedOutputs[row.id] = extra;
  }
  return {
    workflowId: wf.id,
    changeId: wf.changeId,
    frozenAt: manifest.frozenAt,
    fingerprint,
    finalInspectionTaskId,
    taskId,
    task,
    rows,
    materializedOutputs,
    rowMaterializedOutputs,
    initial,
    moduleTest: first === task && !entry ? frozenPythonModule(card) : undefined,
    entry,
    entryCard,
    taskTest,
    ...(dataBuild ? {dataBuild} : {}),
    migration,
    testPilot: testsPlan?.testPilot,
    testCases:
      taskTest && !inheritedSuite && testsPlan
        ? scopedTestCases(
            testsPlan.suites,
            dataBuild?.test ?? taskTest,
            scope,
            testsPlan.testPilot
              ? {task, rows, criteria: testsPlan.criteria}
              : undefined,
          )
        : [],
    inheritedSuite,
    documentationTests: inheritedSuite
      ? [
          ...new Set(
            rows.flatMap(row =>
              dependencies.has(row.id)
                ? (row.verifyCommand ?? '')
                    .split(' && ')
                    .filter(
                      cmd =>
                        cmd.startsWith('npx playwright test ') &&
                        card.includes(cmd) &&
                        qa.includes(cmd) &&
                        frozenTestFiles(cmd).length === 1 &&
                        row.scope?.includes(frozenTestFiles(cmd)[0]!),
                    )
                : [],
            ),
          ),
        ]
      : [],
    dependencies,
    dependents,
    conflictPort:
      initial && !initial.http && initial.scripts?.start === 'node server.mjs'
        ? fixedLoopbackPort(card, qa)
        : undefined,
    card,
    resumeContext: JSON.stringify({
      card,
      changeDir: manifest.changeDir,
      contracts: [...contracts].map(([name, lines]) => ({
        name,
        content: [...lines].join('\n'),
      })),
    }),
    context: JSON.stringify({
      userRequirements: wf.userInput ? userRequirements : undefined,
      card,
      ...(wf.userInput
        ? {
            readOnlyDependents: dependents.map(row => ({
              id: row.id,
              scope: row.scope,
              requirements: row.reqIds,
              verification: row.verifyCommand,
            })),
          }
        : {}),
      documents: compactFrozenDocuments(
        qa,
        documents,
        task,
        manifest.changeDir,
        contracts,
      ),
    }),
  };
}

export type FrozenExecution = ReturnType<typeof frozenExecution>;
export interface BrowserRegression {
  command: string;
  tree: string;
  passed: number;
  casesDigest: string;
  comparison?: import('../verification/testing/return-observation.ts').ObservationProof;
}

export interface IntegrationCheckpoint {
  entryLink?: import('../../shared/quality-acceptance.ts').EntryLinkRepair;
  entryLinkContinuation?: string;
  workflowId: string;
  workspace?: import('./frozen-publication.ts').FrozenPublication;
  taskTest?: string;
  frozenAt: string;
  fingerprint: string;
  taskId: string;
  code: string;
  base: string;
  origin: string;
  commit: string;
  tree: string;
  revision: number;
  commandHash: string;
  systemRepair?: {
    browserRegression?: BrowserRegression;
    testReplay?: import('../../shared/quality-acceptance.ts').ReplayProposal;
    testExtension?: import('../../shared/quality-acceptance.ts').TestExtension;
    lane: 'acceptance' | 'business';
    evidenceId: string;
    issueId: string;
  };
}

interface BoundTask {
  readonly workflowId: string;
  readonly code: string;
  readonly taskId: string;
  readonly frozenAt?: string;
}

const GIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function failedRepairWithoutCandidate(
  store: ForgeStore,
  sessionId: string,
  repoId: string,
  task: BoundTask,
  threadId: string,
  receipt: {
    eventId: number;
    commitSha: string;
    tree: string;
    raw: string;
    command: string;
    revision: number;
  },
) {
  const db = store.db;
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='orch_coding_budget'",
      )
      .get()
  )
    return false;
  const owner = frozenDispatch(
    db,
    sessionId,
    repoId,
    task.workflowId,
    task.taskId,
  );
  if (
    !owner ||
    owner.id !== threadId ||
    typeof owner.dispatch !== 'string' ||
    owner.fingerprint !== JSON.parse(receipt.raw).fingerprint ||
    !(
      (owner.status === 'failed' &&
        (owner.task_status === 'failed' || owner.task_status === 'ready')) ||
      (owner.status === 'dispatched' && owner.task_status === 'dispatched')
    )
  )
    return false;

  // Admission can fail before a writer starts. Follow only the contiguous retry chain.
  const failure = db
    .prepare(
      `SELECT json_extract(f.data_json,'$.workerId') AS worker,
      json_extract(f.data_json,'$.error') AS error, p.worktree_path, budget.failure
    FROM orch_dispatches d
    JOIN chief_thread_events f ON f.thread_id=? AND f.kind='worker-failed'
      AND json_extract(f.data_json,'$.readOnly')=0
    JOIN orch_dispatches p ON p.id=json_extract(f.data_json,'$.dispatchId')
      AND p.task_id=d.task_id AND p.status='failed' AND p.worktree_path=d.worktree_path
    JOIN orch_coding_budget budget ON budget.dispatch=p.id
    JOIN chief_thread_events r ON r.thread_id=f.thread_id AND r.kind='node-repair'
      AND r.id>? AND r.id<f.id AND json_extract(r.data_json,'$.base')=?
      AND json_extract(r.data_json,'$.taskId')=d.task_id
    JOIN orch_dispatches first ON first.id=json_extract(r.data_json,'$.dispatchId')
      AND first.task_id=d.task_id AND first.attempt_number<=p.attempt_number
    JOIN orch_coding_budget original ON original.dispatch=first.retry_of_dispatch_id
      AND original.task=d.task_id AND original.tree=?
    WHERE d.id=? AND EXISTS (SELECT 1 FROM chief_thread_events s WHERE s.thread_id=f.thread_id
      AND s.kind='worker-start' AND s.id>r.id AND s.id<f.id
      AND json_extract(s.data_json,'$.readOnly')=0
      AND json_extract(s.data_json,'$.workerId')=json_extract(f.data_json,'$.workerId'))
    AND NOT EXISTS (SELECT 1 FROM chief_thread_events n WHERE n.thread_id=f.thread_id
      AND json_extract(n.data_json,'$.readOnly') IS NOT 1
      AND ((n.id>f.id AND n.kind IN ('worker-start','worker-failed'))
        OR (n.id>r.id AND n.kind IN ('worker-end','node-repair'))))
    AND NOT EXISTS (SELECT 1 FROM orch_dispatches a LEFT JOIN orch_coding_budget b ON b.dispatch=a.id
      LEFT JOIN orch_dispatches prev ON prev.id=a.retry_of_dispatch_id
      WHERE a.task_id=d.task_id AND a.attempt_number>=first.attempt_number
      AND (b.dispatch IS NULL OR b.candidate IS NOT NULL OR b.tree IS NOT NULL
        OR b.task<>original.task OR b.fingerprint<>original.fingerprint OR b.owner<>original.owner
        OR b.project<>original.project OR b.workflow<>original.workflow OR b.card<>original.card
        OR a.worktree_path IS NOT d.worktree_path OR a.run_id<>d.run_id
        OR prev.task_id IS NOT d.task_id OR prev.attempt_number IS NOT a.attempt_number-1
        OR prev.worktree_path IS NOT d.worktree_path
        OR (a.id<>d.id AND a.status<>'failed')
        OR (a.attempt_number>p.attempt_number AND a.status='failed' AND b.failure IS NOT 'blocked')))`,
    )
    .get(
      threadId,
      receipt.eventId,
      receipt.commitSha,
      receipt.tree,
      owner.dispatch,
    );
  if (typeof failure?.worker !== 'string') return false;
  const draft = store.v4.getScopedEditReceipt(failure.worker);
  const qualityFailure = String(failure.error).startsWith('TEST_QUALITY:');
  if (!draft) return !qualityFailure;
  const scope: string[] = JSON.parse(String(owner.scope_json));
  return (
    failure.failure === 'protocol' &&
    qualityFailure &&
    Array.isArray(scope) &&
    draft.sessionId === sessionId &&
    draft.repoId === repoId &&
    draft.baseCommit === receipt.commitSha &&
    draft.verifyCommand === receipt.command &&
    (draft.verifyCommandRevision ?? 0) === receipt.revision &&
    typeof failure.worktree_path === 'string' &&
    !relative(failure.worktree_path, draft.repositoryRoot) &&
    draft.authorizedPaths.length === scope.length &&
    scope.every(file => draft.authorizedPaths.includes(file)) &&
    draft.edits.length > 0 &&
    draft.edits.every(
      edit =>
        scope.includes(edit.path) && sha256Text(edit.content) === edit.sha256,
    )
  );
}

export function boundTaskExecution(
  store: ForgeStore,
  sessionId: string,
  task: BoundTask,
) {
  // Select the current records before matching them. An older matching pair
  // must not hide a new candidate that is still missing its receipt.
  const row = store.db
    .prepare(
      `SELECT t.id, t.status, t.repo_id, t.bot_id, t.provider_session_id, t.mode, t.dispatch_id,
      json_extract(b.data_json,'$.frozenAt') frozen_at, c.id checkpoint_id,
      c.data_json checkpoint, e.data_json worker,
      EXISTS (SELECT 1 FROM chief_thread_events n WHERE n.thread_id=t.id AND n.id>c.id
        AND n.kind IN ('worker-start','worker-end') AND json_extract(n.data_json,'$.readOnly') IS NOT 1) newer_writer
    FROM chief_threads t
    JOIN v4_master_sessions s ON s.id=t.session_id AND s.repo_id=t.repo_id
    JOIN chief_thread_events b ON b.thread_id=t.id AND b.kind='frozen-task-binding'
    LEFT JOIN chief_thread_events c ON c.id=(
      SELECT max(id) FROM chief_thread_events
      WHERE thread_id=t.id AND kind='frozen-integration' AND id>b.id)
    LEFT JOIN chief_thread_events e ON e.id=(
      SELECT max(id) FROM chief_thread_events
      WHERE thread_id=t.id AND kind='worker-end' AND id>b.id AND id<c.id
      AND json_extract(data_json,'$.readOnly')=0)
    WHERE t.session_id=? AND json_extract(b.data_json,'$.workflowId')=?
      AND json_extract(b.data_json,'$.taskId')=? AND json_extract(b.data_json,'$.code')=?
    ORDER BY b.id DESC LIMIT 1`,
    )
    .get(sessionId, task.workflowId, task.taskId, task.code);
  if (!row || (task.frozenAt && row.frozen_at !== task.frozenAt)) return;
  const thread = {id: String(row.id), status: String(row.status)};
  let legacyTree: string | undefined;
  const receipt = () => {
    if (typeof row.checkpoint !== 'string') return;
    const cp = JSON.parse(row.checkpoint);
    const repo = store.getRepository(String(row.repo_id));
    if (
      !repo ||
      cp?.workflowId !== task.workflowId ||
      cp.taskId !== task.taskId ||
      cp.code !== task.code ||
      cp.frozenAt !== row.frozen_at ||
      cp.revision !== (repo.verifyCommandRevision ?? 0) ||
      cp.commandHash !== sha256Text(repo.verifyCommand) ||
      cp.verification?.exitCode !== 0 ||
      cp.verification.command !== repo.verifyCommand.trim() ||
      !GIT_ID.test(cp.tree) ||
      !GIT_ID.test(cp.candidate)
    )
      return;
    const local =
      row.mode === 'local_verification' &&
      row.bot_id === 'local-operator' &&
      row.dispatch_id === null &&
      !row.newer_writer &&
      row.status === 'ready' &&
      cp.localCheck?.id === row.id &&
      cp.candidate === cp.commit &&
      cp.localCheck?.command === cp.taskTest
        ? localExecutionIdentity(
            store,
            sessionId,
            String(row.repo_id),
            thread.id,
            row.checkpoint,
          )
        : undefined;
    const projectFiles: Record<string, string> | undefined = local
      ? cp.localCheck.projectFiles
      : undefined;
    if (projectFiles && !projectFilesCurrent(repo.localPath, projectFiles))
      return;
    const executor =
      local ??
      (typeof row.worker === 'string' && row.mode !== 'local_verification'
        ? workerExecutionIdentity(
            JSON.parse(row.worker),
            String(row.bot_id),
            cp.candidate,
            row.provider_session_id
              ? String(row.provider_session_id)
              : undefined,
          )
        : undefined);
    if (!executor || (!local && !hasExecutionReceipt(executor))) {
      if (
        executor &&
        !executor.sessionHash &&
        executor.workerId &&
        executor.model
      )
        legacyTree = cp.tree;
      return;
    }
    return {
      executor,
      local: !!local,
      projectFiles,
      raw: row.checkpoint,
      eventId: Number(row.checkpoint_id),
      revision: repo.verifyCommandRevision ?? 0,
      tree: String(cp.tree),
      commitSha: cp.commit as string,
      base: cp.base as string,
      taskTest: cp.taskTest as string | undefined,
      output: cp.verification.output as string | undefined,
      command: repo.verifyCommand.trim(),
      exitCode: 0,
    };
  };
  const verified = receipt();
  const emptyRepair =
    !!verified &&
    !!row.newer_writer &&
    failedRepairWithoutCandidate(
      store,
      sessionId,
      String(row.repo_id),
      task,
      thread.id,
      verified,
    );
  const unchanged = !!verified && (!row.newer_writer || emptyRepair);
  const pausedAtScopeGate =
    thread.status === 'paused' &&
    !!verified &&
    !row.newer_writer &&
    !!store.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='chief_heartbeat_threads'",
      )
      .get() &&
    !!store.db
      .prepare(
        `SELECT 1 FROM chief_heartbeat_threads h
         JOIN chief_thread_events e ON e.id=(SELECT max(id) FROM chief_thread_events
           WHERE thread_id=h.id AND id>? AND kind='route-blocked')
         WHERE h.id=? AND h.last_signal='failed' AND h.fingerprint=? AND h.consecutive>=2
           AND h.checkpoint_id=? AND json_extract(e.data_json,'$.effect')='freeze_and_consult_critic'
           AND json_extract(e.data_json,'$.reasonCodes')='["repeated_error_fingerprint"]'`,
      )
      .get(
        verified.eventId,
        thread.id,
        sha256Text(codingScopeConflict),
        'slice-' + verified.commitSha.slice(0, 12),
      );
  const rejectedDispatch =
    !!verified &&
    !row.newer_writer &&
    (thread.status === 'failed' || pausedAtScopeGate) &&
    !!store.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='orch_dispatches'",
      )
      .get() &&
    !!store.db
      .prepare(
        `SELECT 1 FROM chief_threads t
      JOIN orch_tasks a ON a.id=t.orca_task_id AND a.status='completed'
      JOIN orch_dispatches d ON d.id=t.dispatch_id AND d.task_id=a.id AND d.status='completed'
      WHERE t.id=? AND d.worktree_path=t.worktree_path
        AND (EXISTS (SELECT 1 FROM chief_thread_events n WHERE n.thread_id=t.id AND n.id>? AND n.kind IN ('resumed','instruction'))
          OR (t.error='仓库未定义所选门禁。' AND NOT EXISTS (
            SELECT 1 FROM chief_thread_events n WHERE n.thread_id=t.id AND n.id>?
            AND n.kind IN ('gate','rollback','repair-base'))))
        AND NOT EXISTS (SELECT 1 FROM orch_dispatches n WHERE n.task_id=a.id AND n.attempt_number>d.attempt_number)`,
      )
      .get(thread.id, verified.eventId, verified.eventId);
  return {
    ...thread,
    receipt: verified,
    legacyTree,
    unchanged,
    retainedFailure:
      rejectedDispatch || (emptyRepair && thread.status === 'failed'),
  };
}

export function pinnedVerificationAllowed(
  plan: FrozenExecution,
  registered: string,
  claim?: unknown,
) {
  if (!plan.entry || (!plan.entry.http && plan.entry.command !== registered))
    return false;
  if (plan.initial?.http) return claim === undefined;
  return !!plan.taskTest && (claim === undefined || claim === plan.taskTest);
}

export function independentRetryBase(
  plan: Pick<FrozenExecution, 'task' | 'rows' | 'initial'>,
  checkpoints: readonly IntegrationCheckpoint[],
  base: string,
) {
  if (plan.initial || !plan.task.scope?.length) return;
  const at = checkpoints.findIndex(c => c.commit === base);
  if (at < 0 || at === checkpoints.length - 1) return;
  const before = new Set(checkpoints.slice(0, at + 1).map(cp => cp.code));
  if (!plan.task.deps.every(d => before.has(d))) return;
  for (const cp of checkpoints.slice(at + 1)) {
    const other = plan.rows.find(t => t.id === cp.code);
    if (!other?.scope?.length || scopesOverlap(plan.task.scope, other.scope))
      return;
  }
  return checkpoints[at];
}

export function integrationState(
  store: ForgeStore,
  repoId: string,
  sessionId: string,
  plan: FrozenExecution,
  revision: number,
  command: string,
) {
  const rows = store.db
    .prepare(
      `SELECT e.data_json,t.id,t.mode,t.bot_id,t.dispatch_id FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
 WHERE t.repo_id=? AND t.session_id=? AND e.kind='frozen-integration'
 AND json_extract(e.data_json,'$.workflowId')=? AND json_extract(e.data_json,'$.frozenAt')=? ORDER BY e.id`,
    )
    .all(repoId, sessionId, plan.workflowId, plan.frozenAt);
  const checkpoints = rows.map(r => {
    const raw = String(r.data_json);
    const cp = JSON.parse(raw);
    if (
      (r.mode === 'local_verification' || cp.localCheck) &&
      (r.mode !== 'local_verification' ||
        r.bot_id !== 'local-operator' ||
        r.dispatch_id !== null ||
        cp.localCheck?.id !== r.id ||
        !localExecutionIdentity(store, sessionId, repoId, String(r.id), raw))
    )
      throw Error('本地集成记录与原始验证回执不一致。');
    return cp as IntegrationCheckpoint;
  });
  let latest: IntegrationCheckpoint | undefined;
  for (const cp of checkpoints) {
    if (
      cp.fingerprint !== plan.fingerprint ||
      cp.revision !== revision ||
      cp.commandHash !== sha256Text(command) ||
      cp.base !== (latest?.commit ?? cp.origin)
    )
      throw Error('集成基线或验收版本已变化，需重新验证。');
    latest = cp;
  }
  const done = new Set(checkpoints.map(c => c.code));
  const missing = plan.task.deps.filter(code => !done.has(code));
  if (missing.length)
    throw Error('等待已验证的依赖提交：' + missing.join(', '));
  return {latest, done, checkpoints};
}
