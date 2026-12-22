import {randomUUID} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import type {ForgeStore} from '../persistence/database.ts';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import type {TestArtifact} from '../../shared/testing-types.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';
import {sha256Canonical, sha256Text} from '../core/canonical-json.ts';
import {guardCandidatePatch} from '../daemon/runtime-watchdog.ts';
import {analyzeTestQualityInDiff} from '../core/static-gates.ts';
import {
  prepareNodeTestMigration,
  retainsNodeMigration,
  supplementsNodeMigration,
  missingTestTitles,
  protectTest,
} from '../bots/scoped-bot-edit.ts';
import {
  originalTestInputs,
  readOriginalTest,
} from '../verification/testing/node-acceptance.ts';
import {readNodeScreenshots} from '../verification/testing/run-acceptance.ts';
import {matchesFrozenProject} from '../verification/testing/frozen-project-records.ts';
import {
  permittedSource,
  projectFilesCurrent,
  readLocalSource,
} from './local-task-files.ts';
import {BrowserArtifacts} from '../verification/testing/executor.ts';
import {projectSessionPlan} from '../session/session-plan-projection.ts';
import {SpecWorkflowStore} from './spec-workflow-store.ts';
import {
  boundTaskExecution,
  frozenExecution,
  integrationState,
} from './frozen-execution.ts';
import {runFrozenChecks} from './frozen-checks.ts';
import {nodeScreenshotPaths, nodeTestFiles} from './initial-verification.ts';

export interface LocalRepairRequest {
  sessionId: string;
  workflowId: string;
  code: string;
  commit: string;
  checkout: string;
  excludeManualPrint?: boolean;
  hostOperated?: boolean;
  supplementTests?: boolean;
  projectRoot?: boolean;
}

function localContext(store: ForgeStore, input: LocalRepairRequest) {
  const {sessionId, workflowId, code} = input;
  const session = store.v4.getSessionOrThrow(sessionId);
  const repo = session.repoId && store.getRepository(session.repoId);
  const view = projectSessionPlan(store, sessionId, {channelId: 'main'});
  const workflow =
    view.changeId &&
    SpecWorkflowStore.readByChangeId(
      store.db,
      session.workspacePath,
      view.changeId,
    );
  const all = view.phases
    .flatMap(phase => phase.tasks)
    .filter(task => !task.parentId);
  const owner = all.find(task => task.id === code);
  if (
    !repo ||
    session.sessionKind !== 'workspace' ||
    relative(repo.localPath, session.workspacePath) ||
    !workflow ||
    workflow.status !== 'handed_off' ||
    workflow.id !== workflowId ||
    workflow.repoId !== repo.id ||
    workflow.userInput?.sessionId !== sessionId ||
    owner?.workflowId !== workflowId ||
    !owner.bindingId ||
    !owner.fileScope ||
    owner.stale ||
    owner.writerBusy ||
    owner.acceptance?.state === 'passed' ||
    owner.status === 'blocked' ||
    all.some(t => t.status === 'in_progress' || t.writerBusy) ||
    store.db
      .prepare(
        "SELECT 1 FROM chief_threads WHERE repo_id=? AND (operation IS NOT NULL OR status IN ('running','starting','queued'))",
      )
      .get(repo.id)
  )
    throw Error('当前项目、冻结任务或写入状态不允许登记本地修复。');
  const plan = frozenExecution(
    workflow,
    owner.bindingId,
    owner.fileScope,
    repo.verifyCommand,
  );
  const revision = repo.verifyCommandRevision ?? 0;
  const state = integrationState(
    store,
    repo.id,
    sessionId,
    plan,
    revision,
    repo.verifyCommand,
  );
  const base = state.latest;
  const taskTest = plan.taskTest;
  if (
    !base ||
    !plan.entry ||
    plan.entry.http ||
    plan.initial ||
    !taskTest ||
    !plan.testCases.length ||
    plan.entry.command !== repo.verifyCommand ||
    !nodeTestFiles(repo.verifyCommand).length ||
    !taskTest.split(' && ').every(cmd => nodeTestFiles(cmd).length > 0) ||
    (state.done.has(code) && base.code !== code) ||
    plan.task.deps.some(
      id =>
        !all.some(
          t =>
            t.id === id &&
            t.workflowId === workflowId &&
            t.acceptance?.state === 'passed' &&
            !t.stale &&
            !!t.integratedTree,
        ),
    ) ||
    !originalTestInputs(plan.task, plan.rows).length
  )
    throw Error('需要已验证基线、已独立通过的依赖和已登记的原测试迁移命令。');
  const originals = originalTestInputs(plan.task, plan.rows).map(file =>
    readOriginalTest(repo.localPath, file),
  );
  const stamp = sha256Canonical([
    repo.id,
    repo.localPath,
    revision,
    plan.fingerprint,
    base,
    owner.linkedThreadId,
    owner.updatedAt,
    ...originals.map(o => o.sha),
    ...plan.task.deps.map(
      id => all.find(t => t.id === id)?.acceptance?.receipt,
    ),
  ]);
  return {
    repo,
    workflow,
    plan,
    base,
    owner,
    scope: owner.fileScope,
    channelId: view.channelId,
    revision,
    taskTest,
    stamp,
    originals,
  };
}

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const lines = (s: string) => s.replace(/\r\n/g, '\n');

async function bindProjectFiles(
  git: TaskGitCandidate,
  context: ReturnType<typeof localContext>,
  tree: string,
) {
  const {repo, plan} = context;
  if (
    plan.rows.some(
      row => row.id !== plan.task.id && !plan.dependencies.has(row.id),
    )
  )
    throw Error('仅覆盖全部模块的终验任务可登记项目目录复测。');
  const files: Record<string, string> = {};
  for (const row of plan.rows) {
    for (const file of row.scope ?? []) {
      if (!permittedSource(file))
        throw Error('不支持项目目录复测的文件：' + file);
      const source = readLocalSource(repo.localPath, file, 512 * 1024);
      const blob = await git.readTreeFile(
        repo.localPath,
        tree,
        file,
        512 * 1024,
      );
      if (source === null || lines(source) !== lines(blob.toString('utf8')))
        throw Error('项目交付文件与终验提交不一致：' + file);
      files[file] = sha256Text(source);
    }
    for (const file of originalTestInputs(row, plan.rows))
      files[file] = readOriginalTest(repo.localPath, file).sha;
  }
  return files;
}

async function checkProjectRoot(
  git: TaskGitCandidate,
  context: ReturnType<typeof localContext>,
  files: Record<string, string>,
) {
  const {repo, workflow, base} = context;
  const root = repo.localPath;
  const dirty = await git.git(root, [
    'status',
    '--porcelain=v1',
    '--untracked-files=all',
  ]);
  if (
    (
      await git.git(root, ['--no-replace-objects', 'rev-parse', 'HEAD'])
    ).trim() !== base.origin ||
    !(await matchesFrozenProject(
      git,
      workflow,
      base.origin,
      dirty,
      [],
      Object.keys(files),
    )) ||
    !projectFilesCurrent(root, files)
  )
    throw Error('项目基线、已登记文件或工作区状态已变化。');
}

function regularFile(path: string, limit: number) {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size < 1 ||
    stat.size > limit ||
    relative(realpathSync(path), path)
  )
    throw Error('补充记录必须使用普通、独立、大小合规的文件。');
  return readFileSync(path);
}

export async function readLocalObservation(
  runner: ISandboxProcessRunner,
  checkout: string,
  manifest: string,
  receipt: {commitSha: string; tree: string; executor: {workerId: string}},
) {
  const path = resolve(manifest);
  const {commit, tree, files, notes, screenshots, operation} = JSON.parse(
    regularFile(path, 256 * 1024).toString('utf8'),
  );
  if (
    commit !== receipt.commitSha ||
    tree !== receipt.tree ||
    !files ||
    !Object.hasOwn(files, 'index.html') ||
    Object.keys(files).length > 24 ||
    typeof notes !== 'string' ||
    !notes.trim() ||
    !Array.isArray(screenshots) ||
    !screenshots.length ||
    new Set(screenshots).size !== screenshots.length
  )
    throw Error('实机记录缺少对应版本、页面、观察内容或截图。');
  const git = new TaskGitCandidate(runner);
  const root = realpathSync(checkout);
  for (const [file, hash] of Object.entries(files)) {
    if (!/^[\w-]+\.(?:html|js|css)$/.test(file))
      throw Error('实机记录只能关联入口和本地页面文件。');
    const source = await git.readTreeFile(root, tree, file, 512 * 1024);
    const disk = regularFile(join(root, file), 512 * 1024);
    if (
      sha256Text(lines(source.toString('utf8'))) !== hash ||
      sha256Text(lines(disk.toString('utf8'))) !== hash
    )
      throw Error('实测页面与登记的提交不一致。');
  }
  const captures = new BrowserArtifacts('test');
  for (const name of screenshots) {
    if (typeof name !== 'string' || !/^[a-z0-9_-]{1,90}\.png$/.test(name))
      throw Error('实机截图必须在记录所在目录中。');
    const content = regularFile(join(dirname(path), name), 8 * 1024 * 1024);
    captures.screenshot(name, content.toString('base64'));
    if (captures.error) throw Error(captures.error);
  }
  return {
    checkpoint: receipt.executor.workerId,
    commit,
    tree,
    files,
    notes,
    operation,
    images: captures.files.map(f => ({
      ...f,
      name: 'operator/' + f.name.split('/').at(-1),
    })),
  };
}

async function checkLocalTree(
  runner: ISandboxProcessRunner,
  worktreesRoot: string,
  context: ReturnType<typeof localContext>,
  tree: string,
  parent: string,
  signal?: AbortSignal,
  projectFiles?: Record<string, string>,
) {
  const {repo, plan, taskTest} = context;
  const git = new TaskGitCandidate(runner);
  const root = realpathSync(repo.localPath);
  const runs: {
    command: string;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    durationMs: number;
    screenshots: string[];
  }[] = [];
  const images: TestArtifact[] = [];
  const execute = (cwd: string) =>
    runFrozenChecks(
      runner,
      cwd,
      root,
      repo.verifyCommand,
      120000,
      {
        ...plan,
        captureNode: (cmd, result, dir) => {
          const evidence =
            taskTest.split(' && ').includes(cmd) &&
            !result.timedOut &&
            result.exitCode === 0 &&
            nodeScreenshotPaths(result.stdout).length
              ? readNodeScreenshots(dir, result.stdout)
              : [];
          images.push(...evidence);
          runs.push({
            command: cmd,
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            durationMs: result.durationMs,
            screenshots: evidence.map(i => i.name),
          });
        },
      },
      [],
      signal,
    );
  const checked = await git.verifyTree(
    root,
    worktreesRoot,
    parent,
    tree,
    execute,
  );
  let result = checked.result;
  if (
    projectFiles &&
    !checked.inputsChanged &&
    !result.timedOut &&
    result.exitCode === 0
  ) {
    await checkProjectRoot(git, context, projectFiles);
    runs.length = 0;
    images.length = 0;
    result = await execute(root);
    await checkProjectRoot(git, context, projectFiles);
  }
  if (
    checked.inputsChanged ||
    result.timedOut ||
    result.exitCode !== 0 ||
    !runs.length ||
    images.length > 16 ||
    images.reduce((s, f) => s + f.size, 0) > 8 * 1024 * 1024 ||
    new Set(images.map(f => f.name)).size !== images.length
  )
    throw Error(
      '本地提交未通过冻结验证或截图不合规。' +
        (result.stderr || result.stdout).slice(-1000),
    );
  return {runs, images, result};
}

export async function recheckLocalRepair(
  store: ForgeStore,
  runner: ISandboxProcessRunner,
  worktreesRoot: string,
  input: LocalRepairRequest,
  requested: readonly string[],
  signal?: AbortSignal,
) {
  const context = localContext(store, input);
  const {owner, base, repo, taskTest, plan} = context;
  const cp = boundTaskExecution(store, input.sessionId, {
    workflowId: input.workflowId,
    code: input.code,
    taskId: plan.taskId,
  });
  const receipt = cp?.receipt;
  const commands = [
    ...new Set([repo.verifyCommand, ...taskTest.split(' && ')]),
  ];
  if (
    !cp?.unchanged ||
    !receipt?.local ||
    cp.id !== owner.linkedThreadId ||
    base.commit !== input.commit ||
    receipt.commitSha !== input.commit ||
    receipt.taskTest !== taskTest ||
    receipt.command !== repo.verifyCommand ||
    receipt.tree !== owner.integratedTree ||
    JSON.stringify(requested) !== JSON.stringify(commands)
  )
    throw Error('独立复测须匹配原提交和冻结命令。');
  const startedAt = new Date().toISOString();
  const {runs, images} = await checkLocalTree(
    runner,
    worktreesRoot,
    context,
    receipt.tree,
    receipt.base,
    signal,
    receipt.projectFiles,
  );
  if (
    localContext(store, input).stamp !== context.stamp ||
    runs.length !== commands.length ||
    !runs.every((r, i) => r.command === commands[i] && r.exitCode === 0)
  )
    throw Error('复测中版本发生变化或命令未完整执行。');
  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    node: process.version,
    projectRoot: receipt.projectFiles ? repo.localPath : undefined,
    runs,
    images,
  };
}

export async function verifyLocalRepair(
  store: ForgeStore,
  runner: ISandboxProcessRunner,
  worktreesRoot: string,
  input: LocalRepairRequest,
  signal?: AbortSignal,
) {
  const {sessionId, workflowId, code, commit} = input;
  if (!oid.test(commit)) throw Error('需要完整的本地提交 ID。');
  const context = localContext(store, input);
  const {
    repo,
    plan,
    base,
    owner,
    scope,
    channelId,
    revision,
    taskTest,
    stamp,
    originals,
  } = context;
  const git = new TaskGitCandidate(runner);
  const path = realpathSync(input.checkout);
  const root = realpathSync(repo.localPath);
  const checkSource = async () => {
    if (
      !relative(path, root) ||
      relative(await git.root(path), path) ||
      relative(
        await git.commonDirectory(path),
        await git.commonDirectory(root),
      ) ||
      (
        await git.git(path, [
          'status',
          '--porcelain=v1',
          '--untracked-files=all',
        ])
      ).trim() ||
      (
        await git.git(path, ['--no-replace-objects', 'rev-parse', 'HEAD'])
      ).trim() === base.origin
    )
      throw Error('需要同一仓库中的干净独立工作树。');
    await git.git(path, [
      '--no-replace-objects',
      'merge-base',
      '--is-ancestor',
      commit,
      'HEAD',
    ]);
    if (
      (
        await git.git(root, ['--no-replace-objects', 'rev-parse', 'HEAD'])
      ).trim() !== base.origin
    )
      throw Error('项目根基线已变化。');
  };
  await checkSource();
  const [parent, tree] = (
    await git.git(path, [
      '--no-replace-objects',
      'show',
      '-s',
      '--no-show-signature',
      '--format=%P%x00%T',
      commit,
      '--',
    ])
  )
    .trim()
    .split('\0');
  if (parent !== base.commit || !tree || !oid.test(tree))
    throw Error('本地提交必须直接基于最新集成版本。');
  const diff = (args: string[]) =>
    git.git(path, [
      '--no-replace-objects',
      'diff',
      '--no-ext-diff',
      '--no-renames',
      '--no-textconv',
      ...args,
      parent,
      commit,
      '--',
    ]);
  const changed = (await diff(['--name-only', '-z']))
    .split('\0')
    .filter(Boolean);
  if (
    !changed.length ||
    changed.some(name => !scope.includes(name)) ||
    (await diff(['--name-only', '--diff-filter=DTUXB'])).trim()
  )
    throw Error('提交范围不匹配或含有非普通改动。');
  const patch = await diff([]);
  const issues = guardCandidatePatch(patch, changed, scope, 'engineer', false);
  if (issues.length || !analyzeTestQualityInDiff(patch).passed)
    throw Error('本地修复未通过补丁与测试质量检查。' + issues.join(' '));
  const outputs = new Map<string, string>();
  for (const file of scope)
    outputs.set(
      file,
      (await git.readTreeFile(root, tree, file, 512 * 1024)).toString('utf8'),
    );
  const beforeFiles = (
    await git.git(path, [
      '--no-replace-objects',
      '--literal-pathspecs',
      'ls-tree',
      '-r',
      '--name-only',
      '-z',
      parent,
      '--',
      ...scope,
    ])
  ).split('\0');
  const allowedInputs = [...scope, ...(plan.task.inputs ?? [])];
  const targets = new Set<string>();
  const supplement = input.supplementTests ? plan.testCases[0] : undefined;
  const prior =
    base.code === code
      ? boundTaskExecution(store, sessionId, {
          workflowId,
          code,
          taskId: plan.taskId,
        })
      : undefined;
  const sameLocalBase =
    prior?.unchanged &&
    prior.receipt?.local &&
    prior.id === owner.linkedThreadId &&
    prior.receipt.commitSha === parent &&
    prior.receipt.tree === owner.integratedTree;
  if (input.supplementTests) {
    if (
      !supplement ||
      originals.length !== 1 ||
      changed.length !== 1 ||
      plan.testCases.length !== 1
    )
      throw Error('补充回归只允许修改单个已登记的原测试目标。');
    if (
      base.code === code &&
      (owner.acceptance?.state !== 'failed' || !sameLocalBase)
    )
      throw Error('仅可在最新本地验证提交被独立复核退回后补充回归。');
  }
  for (const original of originals) {
    const file = 'tests/' + original.file;
    const content = outputs.get(file);
    const previous = beforeFiles.includes(file)
      ? (await git.readTreeFile(root, parent, file, 512 * 1024)).toString(
          'utf8',
        )
      : null;
    const retained = !changed.includes(file);
    const migrated = prepareNodeTestMigration(
      original.content,
      allowedInputs,
      plan.testCases,
      supplement || retained ? null : previous,
    );
    if (retained) {
      const suite = plan.testCases.find(s => s.files.includes(file));
      if (
        supplement ||
        !sameLocalBase ||
        !suite ||
        !content ||
        content !== previous ||
        !migrated ||
        !retainsNodeMigration(migrated, suite.key, content)
      )
        throw Error('未修改的测试必须匹配本任务最新的完整迁移回执。' + file);
      continue;
    }
    if (
      !content ||
      !migrated ||
      (supplement
        ? (previous !== null) !== (base.code === code) ||
          !supplement.files.includes(file) ||
          !supplementsNodeMigration(migrated, supplement.key, previous, content)
        : lines(content) !== lines(migrated)) ||
      !protectTest(previous ?? '', content)
    )
      throw Error('必须完整保留已提交测试并按冻结卡迁移原测试。' + file);
    targets.add(file);
  }
  if (
    changed.some(
      f =>
        /^(?:tests?|docs|artifacts)\/|\.(?:test|spec|verify)\./i.test(f) &&
        !targets.has(f),
    ) ||
    missingTestTitles(plan.testCases, outputs).length
  )
    throw Error('不得修改未授权测试、证据或遗漏主责用例。');
  const projectFiles = input.projectRoot
    ? await bindProjectFiles(git, context, tree)
    : undefined;
  const {result, runs, images} = await checkLocalTree(
    runner,
    worktreesRoot,
    context,
    tree,
    parent,
    signal,
  );
  await checkSource();
  if (projectFiles) await checkProjectRoot(git, context, projectFiles);
  const id = 'local-check-' + randomUUID();
  const now = new Date().toISOString();
  const binding = {
    workflowId,
    code,
    taskId: plan.taskId,
    frozenAt: plan.frozenAt,
    owner: owner.ownerLabel,
    scope,
    hasAcceptancePlan: true,
  };
  const checkpoint = {
    ...binding,
    fingerprint: plan.fingerprint,
    base: parent,
    origin: base.origin,
    commit,
    tree,
    candidate: commit,
    revision,
    commandHash: sha256Text(repo.verifyCommand),
    taskTest,
    documentationTests: plan.documentationTests,
    verification: {
      command: repo.verifyCommand,
      exitCode: result.exitCode,
      output: result.stdout.slice(-2000),
      nodeScreenshotCommand: result.nodeScreenshotCommand,
    },
    localCheck: {
      id,
      command: taskTest,
      changed,
      runs,
      projectFiles,
      hostOperated: input.hostOperated || undefined,
      supplementTests: input.supplementTests || undefined,
      excludedManualCheck: input.excludeManualPrint
        ? '用户取消本轮额外的实机打印与打印预览，未执行。保留自动化断言。'
        : undefined,
      imageDigest: sha256Canonical(images),
      node: process.version,
      verifiedAt: now,
    },
  };
  return store.atomic(() => {
    signal?.throwIfAborted();
    if (localContext(store, input).stamp !== stamp)
      throw Error('验证期间冻结任务或上游集成已变化。');
    const raw = JSON.stringify(checkpoint);
    store.db
      .prepare(
        `INSERT INTO chief_threads(
      id,session_id,repo_id,source_session_id,channel_id,bot_id,title,goal,mode,status,worktree_path,scope_json,base_commit,created_at,updated_at,last_summary)
      VALUES (?,?,?,?,?,'local-operator',?,?,'local_verification','ready',?,?,?,?,?,?)`,
      )
      .run(
        id,
        sessionId,
        repo.id,
        sessionId,
        channelId,
        '本地验证 · ' + code,
        owner.title,
        path,
        JSON.stringify(scope),
        parent,
        now,
        now,
        '已验证本地提交 ' + commit.slice(0, 10) + '，独立复核另计。',
      );
    const write = store.db.prepare(
      'INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES (?,?,?,?)',
    );
    write.run(id, 'frozen-task-binding', JSON.stringify(binding), now);
    write.run(id, 'frozen-integration', raw, now);
    store.setMeta(
      'local-checkpoint:' + id,
      sha256Canonical([sessionId, repo.id, id, raw]),
    );
    if (images.length) store.setMeta('local-check-images:' + id, images);
    const saved = boundTaskExecution(store, sessionId, binding);
    if (saved?.receipt?.raw !== raw || !saved.receipt.local || !saved.unchanged)
      throw Error('本地验证记录校验失败。');
    return checkpoint;
  });
}
