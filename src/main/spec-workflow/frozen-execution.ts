import {readFileSync, realpathSync} from 'node:fs';
import {join, relative} from 'node:path';
import type {RequirementSpecWorkflow} from '../../shared/spec-workflow.ts';
import {isConfiguredVerifyCommand} from '../../shared/repository-verification.ts';
import type {ForgeStore} from '../persistence/database.ts';
import {sha256Text, sha256Canonical} from '../core/canonical-json.ts';
import {scopesOverlap} from '../core/glob-scope.ts';
import {parseTasksMarkdown} from '../orchestration/spec-task-graph.ts';
import {fixedLoopbackPort} from './static-entry-verification.ts';
import {
  initialTask,
  frozenPythonModule,
  initialVerification,
  frozenTestFiles,
  nodeTestFiles,
} from './initial-verification.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';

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
  const parsed = parseTasksMarkdown(markdown, wf.changeId);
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
  const card = read(task.specFile || 'tasks/Task-' + task.id + '.md');
  const qa = read('test.md');
  const first = initialTask(rows);
  const entryCard =
    first === task
      ? card
      : first
        ? read(first.specFile || 'tasks/Task-' + first.id + '.md')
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
  const tests = frozenTestFiles(command);
  const dependencies = new Set(task.deps);
  for (const id of dependencies) {
    for (const dep of rows.find(t => t.id === id)?.deps ?? [])
      dependencies.add(dep);
  }
  const inheritedSuite =
    !!entry &&
    tests.length > 0 &&
    scope.length > 0 &&
    scope.every(file => file.endsWith('.md')) &&
    command
      .split(' && ')
      .every(step => card.includes(step) && qa.includes(step)) &&
    tests.every(file => {
      const owners = rows.filter(t => t.scope?.includes(file));
      return (
        owners.length > 0 &&
        owners.every(
          owner =>
            dependencies.has(owner.id) &&
            frozenTestFiles(owner.verifyCommand ?? '').includes(file),
        )
      );
    });
  const taskTest =
    inheritedSuite ||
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
    return /^(?:design\.md|prd\.md|specs\/[\w-]+\/spec\.md)$/.test(name)
      ? [{name, content: read(name)}]
      : [];
  });
  const fingerprint = sha256Canonical([
    manifest.frozenAt,
    manifest.files.filter(
      f =>
        !f.relPath.endsWith('/tasks.md') && !f.relPath.endsWith('/evidence.md'),
    ),
    markdown.replace(/^(- \[)x\]/gm, '$1 ]'),
  ]);
  return {
    workflowId: wf.id,
    changeId: wf.changeId,
    frozenAt: manifest.frozenAt,
    fingerprint,
    taskId,
    task,
    rows,
    initial,
    moduleTest: first === task && !entry ? frozenPythonModule(card) : undefined,
    entry,
    entryCard,
    taskTest,
    inheritedSuite,
    dependencies,
    conflictPort:
      initial && !initial.http && initial.scripts?.start === 'node server.mjs'
        ? fixedLoopbackPort(card, qa)
        : undefined,
    card,
    context: JSON.stringify({
      card,
      documents: [{name: 'test.md', content: qa}, ...documents],
    }),
  };
}

export type FrozenExecution = ReturnType<typeof frozenExecution>;
export interface IntegrationCheckpoint {
  workflowId: string;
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
      `SELECT e.data_json FROM chief_thread_events e JOIN chief_threads t ON t.id=e.thread_id
 WHERE t.repo_id=? AND t.session_id=? AND e.kind='frozen-integration'
 AND json_extract(e.data_json,'$.workflowId')=? AND json_extract(e.data_json,'$.frozenAt')=? ORDER BY e.id`,
    )
    .all(repoId, sessionId, plan.workflowId, plan.frozenAt);
  const checkpoints = rows.map(
    r => JSON.parse(String(r.data_json)) as IntegrationCheckpoint,
  );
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
