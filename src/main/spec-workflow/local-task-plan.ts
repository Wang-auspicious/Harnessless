import {existsSync, lstatSync, readFileSync, realpathSync} from 'node:fs';
import {basename, dirname, join, relative} from 'node:path';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import {scopesOverlap} from '../core/glob-scope.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {sameWorkspacePath} from '../persistence/workspace-path.ts';
import {inWorkflowScope} from '../session/workflow-scope.ts';
import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';
import {
  currentSpecificationApproved,
  listChangePackageFiles,
} from './change-package-documents.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';

export interface LocalTaskBinding {
  readonly workflowId: string;
  readonly code: string;
  readonly revision: string;
  readonly paths: readonly string[];
}

export interface LocalTaskOutput extends LocalTaskBinding {
  readonly fingerprint?: string;
  readonly threadId?: string;
  readonly active?: boolean;
  readonly receipt?: {
    readonly passed: boolean;
    readonly command: string;
    readonly inputs: Readonly<Record<string, string>>;
  };
  readonly inputHashes?: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
}

const SOURCE = /\.(?:[cm]?js|tsx?|jsx|py|css|json|html?)$/i;
const PROTECTED =
  /(?:^|\/)(?:\.[^/]*|node_modules|vendor|migrations?|(?:secrets?|credentials?|auth|tokens?|passwords?|private[-_]?keys?)(?:[._-][^/]*)?|infra|deploy|docs\/(?:changes|acceptance)|package(?:-lock)?\.json|tsconfig[^/]*\.json|[^/]*\.config\.[^/]+)(?:\/|$)/i;

function readLocalBytes(workspace: string, file: string, maxBytes: number) {
  if (!isSafeRelativeFilePath(file)) throw Error('Unsafe file path: ' + file);
  const root = realpathSync.native(workspace);
  const path = join(root, file);
  let parent = dirname(path);
  while (!lstatSync(parent, {throwIfNoEntry: false})) parent = dirname(parent);
  if (relative(parent, realpathSync.native(parent)))
    throw Error('Linked directory: ' + file);
  const info = lstatSync(path, {throwIfNoEntry: false});
  if (!info) return null;
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > maxBytes ||
    relative(path, realpathSync.native(path))
  )
    throw Error('Requires a separate file review: ' + file);
  return readFileSync(path);
}

export function readIndexedImage(root: string, file: string) {
  if (!/\.(?:jpe?g|png|gif|webp|avif)$/i.test(file) || PROTECTED.test(file))
    throw Error('Not a permitted image input: ' + file);
  const bytes = readLocalBytes(root, file, 16 * 1024 * 1024);
  if (!bytes) return null;
  const header = bytes.subarray(0, 12);
  if (
    header.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
    header
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    /^GIF8[79]a/.test(header.toString('latin1')) ||
    (header.subarray(0, 4).toString() === 'RIFF' &&
      header.subarray(8).toString() === 'WEBP') ||
    header.subarray(4).toString() === 'ftypavif'
  )
    return bytes;
  throw Error('Invalid image input: ' + file);
}

export function readLocalSource(
  workspace: string,
  file: string,
  maxBytes = 128_000,
) {
  const bytes = readLocalBytes(workspace, file, maxBytes);
  if (bytes === null) return null;
  const content = bytes.toString('utf8');
  if (content.includes('\0') || !Buffer.from(content).equals(bytes))
    throw Error('Not a UTF-8 source file: ' + file);
  return content;
}

function jsonLayout(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object')
    return value === null ? 'null' : typeof value;
  if (depth >= 4) return Array.isArray(value) ? 'array' : 'object';
  if (Array.isArray(value))
    return value.length ? [jsonLayout(value[0], depth + 1)] : [];
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 48)
      .map(([name, item]) => [name.slice(0, 80), jsonLayout(item, depth + 1)]),
  );
}
function collectionCounts(value: unknown) {
  if (value === null || typeof value !== 'object') return [];
  const collections = Array.isArray(value)
    ? [['', value] as const]
    : Object.entries(value).slice(0, 48);
  const summary = [];
  for (const [name, rows] of collections) {
    if (!Array.isArray(rows) || !rows.length) continue;
    const first = rows[0];
    const fields =
      first && typeof first === 'object' && !Array.isArray(first)
        ? Object.keys(first).slice(0, 48)
        : [];
    const empty: Record<string, number> = Object.create(null);
    const missing: Record<string, number> = Object.create(null);
    for (const field of fields) {
      let absent = 0;
      let blank = 0;
      for (const row of rows) {
        if (!row || typeof row !== 'object' || !Object.hasOwn(row, field)) {
          absent++;
          continue;
        }
        const cell: unknown = row[field];
        if (
          cell === null ||
          (typeof cell === 'string' && !cell.trim()) ||
          (Array.isArray(cell) && !cell.length)
        )
          blank++;
      }
      if (absent) missing[field.slice(0, 80)] = absent;
      if (blank) empty[field.slice(0, 80)] = blank;
    }
    summary.push({name: name.slice(0, 80), rows: rows.length, empty, missing});
  }
  return summary;
}
function eligibleData(file: string) {
  return (
    isSafeRelativeFilePath(file) &&
    /\.(?:jsonl?|csv|tsv)$/i.test(file) &&
    !PROTECTED.test(file)
  );
}

function taskInstructions(content: string) {
  return content
    .replace(
      /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/,
      (_, header: string) =>
        header
          .split(/\r?\n/)
          .filter(line => !/^(?:updated_at|version):/.test(line))
          .map(line => line.replace(/(\btasks@)\d+\.\d+\.\d+\b/g, '$1'))
          .join('\n') + '\n',
    )
    .replace(/\r\n/g, '\n');
}

function inputDigests(
  root: string,
  inputs: readonly string[],
  reasons: string[],
) {
  const digests: Record<string, string> = {};
  let size = 0;
  for (const path of inputs) {
    try {
      const content = readLocalInput(root, path);
      if (content === null) throw Error('Missing task input: ' + path);
      size += Buffer.byteLength(content);
      if (size > 64 * 1024 * 1024) {
        reasons.push('Split the read-only inputs into smaller tasks.');
        break;
      }
      digests[path] = sha256Text(content);
    } catch (error) {
      reasons.push(
        error instanceof Error ? error.message : 'Invalid task input: ' + path,
      );
    }
  }
  return digests;
}

export function readCheckSource(root: string, file: string) {
  if (!SOURCE.test(file) || PROTECTED.test(file))
    throw Error('Not a permitted check source: ' + file);
  return readLocalSource(root, file);
}

export function readLocalInput(root: string, file: string) {
  if (!eligibleData(file)) throw Error('Not a permitted local input: ' + file);
  return readLocalSource(root, file, 16 * 1024 * 1024);
}

function referencedInputs(
  sources: readonly string[],
  readOnly: readonly string[],
  declared: ReadonlySet<string>,
  steps: string,
) {
  const inputs = new Set(readOnly);
  const folders = new Set(sources.map(dirname));
  for (const file of declared) {
    if (sources.includes(file) || !folders.has(dirname(file))) continue;
    const names = [file, basename(file)].map(name =>
      name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    );
    if (
      new RegExp(
        '(?:^|[^\\w./\\\\-])(?:' + names.join('|') + ')(?![\\w./\\\\-])',
        'u',
      ).test(steps)
    )
      inputs.add(file);
  }
  return [...inputs];
}

export function dependencySources(
  root: string,
  files: Readonly<Record<string, string>>,
) {
  const sources: Record<string, string> = {};
  let remaining = 64000;
  for (const [file, hash] of Object.entries(files)) {
    const content = readCheckSource(root, file);
    if (content === null || sha256Text(content) !== hash)
      throw Error('Dependency changed during dispatch: ' + file);
    if (content.length > remaining) {
      sources[file] = '[Source omitted: exceeds context budget]';
      continue;
    }
    sources[file] = content;
    remaining -= content.length;
  }
  return sources;
}

export function localReadContext(root: string, inputs: readonly string[]) {
  const summaries = [];
  for (const file of inputs) {
    try {
      const content = readLocalInput(root, file);
      if (!content) continue;
      if (!/\.json$/i.test(file)) {
        const lines = content.trimEnd().split(/\r?\n/);
        summaries.push({
          file,
          rows: lines.length,
          layout: /\.jsonl$/i.test(file)
            ? JSON.stringify(jsonLayout(JSON.parse(lines[0] ?? 'null'))).slice(
                0,
                6000,
              )
            : lines[0]?.slice(0, 1000),
        });
        continue;
      }
      const data: unknown = JSON.parse(content);
      const shape = JSON.stringify(jsonLayout(data));
      const counts = collectionCounts(data);
      summaries.push({
        file,
        layout: shape.slice(0, 6000),
        counts:
          JSON.stringify(counts).length <= 6000
            ? counts
            : counts.map(({name, rows}) => ({name, rows})),
      });
    } catch {
      continue;
    }
  }
  return summaries;
}

export function localTaskPlan(
  wf: RequirementSpecWorkflow,
  history: readonly LocalTaskOutput[] = [],
) {
  if (
    wf.triage?.tier !== 'T1' ||
    wf.triage.requiresHumanSignOff ||
    wf.triage.requiresDesignDoc ||
    wf.freezeManifest ||
    wf.pendingAnnotationFreeze ||
    wf.pendingReview ||
    wf.handedOffTaskIds.length ||
    !['drafting', 'changes_requested'].includes(wf.status) ||
    wf.openQuestions.some(q => q.status === 'open') ||
    !/^[\w-][\w.-]*$/.test(wf.changeId)
  )
    return [];
  const root = wf.workspacePath;
  const dir = 'docs/changes/' + wf.changeId + '/';
  if (
    !existsSync(join(root, dir, 'tasks.md')) ||
    !currentSpecificationApproved(wf)
  )
    return [];
  const reviewed = wf.reviewRounds
    .filter(r => r.reviewStage === 'spec' || r.reviewStage === 'full')
    .at(-1)!;
  const files = listChangePackageFiles(root, wf.changeId);
  const text = readFileSync(join(root, dir, 'tasks.md'), 'utf8');
  const parsed = parseTasksMarkdown(text, wf.changeId);
  const lines = text.split(/\r?\n/);
  const roots = parsed.tasks.filter(t => !t.parentId);
  const issues = wf.critiqueFindings.filter(
    f => f.status === 'open' && f.severity === 'blocking',
  );
  if (issues.some(i => i.summary.startsWith('[VETO]'))) return [];
  const declared = new Set(
    roots
      .flatMap(task => task.scope ?? [])
      .filter(file => /\.json$/i.test(file) && eligibleData(file)),
  );
  const tasks = roots.map(task => {
    const reasons: string[] = [];
    const paths: string[] = [];
    const excluded: string[] = [];
    const scope = task.scope ?? [];
    const readOnly = [...(task.inputs ?? [])];
    if (readOnly.length && scopesOverlap(scope, readOnly))
      reasons.push('An input is also in the write scope.');
    const card = dir + (task.specFile || 'tasks/Task-' + task.id + '.md');
    if (
      !task.owner ||
      !task.reqIds.length ||
      !task.verifyCommand ||
      !task.checkpointId ||
      !scope.length
    )
      reasons.push(
        'Missing owner, requirement, checkpoint, scope or verification.',
      );
    if (
      roots.filter(r => r.id === task.id).length !== 1 ||
      !/^[\w.-]+$/.test(task.id)
    )
      reasons.push('Ambiguous task code.');
    if (
      issues.some(
        i =>
          i.targetDoc?.split('#')[0] === card ||
          (i.targetDoc?.split('#')[0] === dir + 'tasks.md' &&
            (!i.contract?.requirement ||
              task.reqIds.includes(i.contract.requirement))),
      )
    )
      reasons.push('Resolve the blocking finding on this task first.');
    for (const file of scope) {
      try {
        if (!SOURCE.test(file) || PROTECTED.test(file)) {
          excluded.push(file);
          continue;
        }
        readLocalSource(root, file);
        paths.push(file);
      } catch {
        // Legacy plans also list existing oversized data files in the source scope.
        if (eligibleData(file) && /\.json$/i.test(file)) {
          readOnly.push(file);
        } else excluded.push(file);
      }
    }
    if (!paths.length) reasons.push('No eligible local source files.');
    const steps: string[] = [];
    for (
      let i = task.lineNumber;
      i < lines.length && /^\s+- /.test(lines[i]!);
      i++
    )
      steps.push(lines[i]!.trim());
    const instructions = files.includes(card)
      ? readFileSync(join(root, card), 'utf8')
      : steps.join('\n');
    if (!instructions.trim()) reasons.push('Missing task instructions.');
    const detail = steps.join('\n') || instructions;
    const inputs = referencedInputs(paths, readOnly, declared, detail);
    const inputHashes = inputDigests(root, inputs, reasons);
    const facts = [
      reviewed.specDigest,
      reviewed.requirementDigest,
      task.id,
      task.title,
      task.owner,
      task.reqIds,
      task.deps,
      scope,
      task.verifyCommand,
      steps,
    ];
    const normalized = taskInstructions(instructions);
    const fingerprint = sha256Canonical([
      ...facts,
      normalized,
      task.checkpointId,
      task.specFile,
      inputs,
    ]);
    const latest = history.find(
      h => h.workflowId === wf.id && h.code === task.id,
    );
    const compatible = (output: LocalTaskOutput) => {
      if (output.fingerprint) return output.fingerprint === fingerprint;
      if (task.inputs?.length) return false;
      const matches = (prior: string) =>
        taskInstructions(prior) === normalized &&
        sha256Canonical([...facts, prior]) === output.revision;
      return (
        matches(instructions) ||
        wf.reviewRounds.some(round =>
          round.baseline?.some(
            doc => doc.file === card && matches(doc.content),
          ),
        )
      );
    };
    const output = latest && compatible(latest) ? latest : undefined;
    const revision = output?.revision ?? fingerprint;
    const current = Boolean(
      output &&
      paths.length &&
      Object.keys(output.files).length === paths.length &&
      paths.every(file => Object.hasOwn(output.files, file)) &&
      Object.entries(output.files).every(([file, hash]) => {
        if (!paths.includes(file)) return false;
        const value = readLocalSource(root, file);
        return value !== null && sha256Text(value) === hash;
      }),
    );
    const receipt = current ? output?.receipt : undefined;
    const check =
      receipt &&
      receipt.command === task.verifyCommand &&
      Object.entries(inputHashes).every(
        ([file, hash]) => receipt.inputs?.[file] === hash,
      )
        ? receipt.passed
          ? 'passed'
          : 'failed'
        : 'pending';
    return {
      workflowId: wf.id,
      code: task.id,
      revision,
      check,
      active: Boolean(output?.active),
      threadId: current ? output?.threadId : undefined,
      owner: task.owner,
      title: task.title,
      requirements: task.reqIds,
      paths,
      excluded,
      inputs,
      inputHashes,
      fingerprint,
      dependencies: task.deps,
      instructions: detail,
      verify: task.verifyCommand ?? '',
      reasons,
      current,
      published: current ? output?.files : undefined,
      receipt,
      supportingFiles: {} as Record<string, string>,
      checked: task.checked,
    };
  });
  for (const task of tasks) {
    for (const other of tasks) {
      if (!other.published || other.code === task.code || other.reasons.length)
        continue;
      const dependency = task.dependencies.includes(other.code);
      const sharedCheck =
        task.published && task.verify && task.verify === other.verify;
      if (!dependency && !sharedCheck) continue;
      for (const [file, digest] of Object.entries(other.published)) {
        if (task.paths.includes(file)) continue;
        task.supportingFiles[file] = digest;
        if (task.receipt?.inputs?.[file] !== digest) task.check = 'pending';
      }
    }
  }
  const active = new Set<string>();
  const done = new Set<string>();
  function dependenciesReady(task: (typeof tasks)[number]): boolean {
    if (done.has(task.code)) return true;
    if (active.has(task.code)) return false;
    active.add(task.code);
    const ready = task.dependencies.every(id => {
      const dep = tasks.find(t => t.code === id);
      return (
        !!dep &&
        dep.current &&
        !dep.active &&
        dep.check === 'passed' &&
        !dep.reasons.length &&
        !dep.excluded.length &&
        dependenciesReady(dep)
      );
    });
    active.delete(task.code);
    if (ready) done.add(task.code);
    return ready;
  }
  for (const task of tasks) {
    if (!dependenciesReady(task))
      task.reasons.push(
        'Waiting for dependencies: ' + task.dependencies.join(', '),
      );
  }
  return tasks.map(({published: _files, receipt: _gate, ...task}) => task);
}

export function availableLocalTasks(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
  wf: RequirementSpecWorkflow,
) {
  const session = store.v4.getSession(sessionId);
  if (
    !session ||
    session.sessionKind !== 'workspace' ||
    !session.repoId ||
    !sameWorkspacePath(wf.workspacePath, session.workspacePath) ||
    !inWorkflowScope(store, sessionId, session.repoId)(wf)
  )
    return [];
  const previous = store.db
    .prepare(
      `SELECT e.data_json, t.id, t.status, t.operation,
      (SELECT g.data_json FROM chief_thread_events g WHERE g.thread_id=t.id
        AND g.kind='gate' AND g.id>e.id AND json_extract(g.data_json,'$.scope')='local-source'
        AND json_extract(g.data_json,'$.publication')=e.id ORDER BY g.id DESC LIMIT 1) AS receipt
    FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
    WHERE t.repo_id=? AND t.session_id=? AND t.source_session_id=?
    AND t.channel_id=? AND e.kind='local-source-checked' AND json_extract(e.data_json,'$.workflowId')=? ORDER BY e.id DESC`,
    )
    .all(session.repoId, sessionId, sessionId, channelId, wf.id)
    .map(row => ({
      ...(JSON.parse(String(row.data_json)) as LocalTaskOutput),
      threadId: String(row.id),
      active: Boolean(
        row.operation ||
        ['starting', 'running', 'queued'].includes(String(row.status)),
      ),
      receipt: row.receipt
        ? (JSON.parse(String(row.receipt)) as LocalTaskOutput['receipt'])
        : undefined,
    }));
  return localTaskPlan(wf, previous);
}

export function reviewedAssignments(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
  workflows: readonly RequirementSpecWorkflow[],
) {
  return workflows.flatMap(workflow => {
    try {
      return availableLocalTasks(store, sessionId, channelId, workflow).flatMap(
        ({
          code,
          workflowId,
          title,
          owner,
          reasons,
          current,
          checked,
          paths,
          excluded,
        }) =>
          owner && !checked && !current && !reasons.length && paths.length
            ? [{workflowId, code, title, owner, excluded}]
            : [],
      );
    } catch {
      // A stale package must not authorize an edit or hide unrelated tasks.
      return [];
    }
  });
}

export function requireLocalTask(
  store: ForgeStore,
  sessionId: string,
  channelId: string,
  workflow: RequirementSpecWorkflow,
  reference: {workflowId: string; code: string},
  botId: string,
) {
  const task = availableLocalTasks(store, sessionId, channelId, workflow).find(
    t => t.code === reference.code,
  );
  if (
    !task ||
    task.checked ||
    task.owner !== botId ||
    workflow.id !== reference.workflowId ||
    task.reasons.length
  )
    throw Error(
      'Local task is not ready: ' +
        reference.code +
        ' ' +
        (task?.reasons.join(' ') ||
          'Check current project, owner and specification approval.'),
    );
  return task;
}

export function boundLocalTask(
  store: ForgeStore,
  threadId: string,
  sessionId: string,
  repoId: string,
  workflow: (id: string) => RequirementSpecWorkflow | null | undefined,
) {
  const row = store.db
    .prepare(
      `SELECT t.session_id,t.repo_id,t.source_session_id,t.channel_id,t.bot_id,t.scope_json,e.data_json
     FROM v4_visible_chief_threads t JOIN chief_thread_events e ON t.id=e.thread_id
     WHERE t.id=? AND e.kind='local-task-binding' ORDER BY e.id DESC LIMIT 1`,
    )
    .get(threadId);
  if (!row) return;
  if (
    row.session_id !== sessionId ||
    row.source_session_id !== sessionId ||
    row.repo_id !== repoId
  )
    throw Error('The task belongs to another project or conversation.');
  const binding = JSON.parse(String(row.data_json)) as LocalTaskBinding;
  const current = workflow(binding.workflowId);
  if (!current) throw Error('The local task is no longer available.');
  const task = requireLocalTask(
    store,
    sessionId,
    String(row.channel_id),
    current,
    binding,
    String(row.bot_id),
  );
  if (
    task.revision !== binding.revision ||
    JSON.stringify(task.paths) !== JSON.stringify(binding.paths) ||
    JSON.stringify(task.paths) !==
      JSON.stringify(JSON.parse(String(row.scope_json)))
  )
    throw Error(
      JSON.stringify({
        code: 'LOCAL_TASK_CHANGED',
        retryable: false,
        next: 'Read the current plan. If the task is still requested and ready, send a new thread_spawn assignment. Do not resume or roll back this thread.',
        assignment: {workflowId: task.workflowId, code: task.code},
      }),
    );
  return task;
}

type Reference = Pick<LocalTaskBinding, 'workflowId' | 'code'>;
type SourceTask = ReturnType<typeof requireLocalTask>;
export async function dispatchLocalTasks<T>(
  requests: readonly Reference[],
  lookup: (ref: Reference) => SourceTask,
  start: (task: SourceTask) => Promise<T>,
) {
  const waiting = new Map(
    requests.map(ref => [JSON.stringify([ref.workflowId, ref.code]), ref]),
  );
  const running = new Map<
    string,
    {paths: readonly string[]; result: Promise<void>}
  >();
  const output = new Map<
    string,
    T | {workflowId: string; task: string; error: string}
  >();
  const order = [...waiting.keys()];
  while (waiting.size || running.size) {
    for (const [key, ref] of waiting) {
      let task: SourceTask;
      try {
        task = lookup(ref);
      } catch (error) {
        output.set(key, {
          workflowId: ref.workflowId,
          task: ref.code,
          error: String(error),
        });
        continue;
      }
      if (
        [...running.values()].some(other =>
          scopesOverlap(other.paths, task.paths),
        )
      )
        continue;
      waiting.delete(key);
      const result = start(task)
        .then(
          value => {
            output.set(key, value);
          },
          (error: unknown) => {
            output.set(key, {
              workflowId: ref.workflowId,
              task: ref.code,
              error: String(error),
            });
          },
        )
        .finally(() => {
          running.delete(key);
        });
      running.set(key, {paths: task.paths, result});
    }
    if (!running.size) break;
    await Promise.race([...running.values()].map(r => r.result));
  }
  return order.map(k => output.get(k)!);
}
