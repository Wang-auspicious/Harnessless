import type {TaskGitCandidate} from '../git/task-git-candidate.ts';
import type {ISandboxProcessRunner} from '../verification/sandbox/contracts.ts';
import type {
  FrozenExecution,
  IntegrationCheckpoint,
} from './frozen-execution.ts';
import {runFrozenChecks} from './frozen-checks.ts';
import {frozenTestFiles} from './initial-verification.ts';

export async function integrateConcurrentTask(input: {
  git: TaskGitCandidate;
  runner: ISandboxProcessRunner;
  root: string;
  path: string;
  repoPath: string;
  plan: Pick<
    FrozenExecution,
    'entry' | 'entryCard' | 'taskTest' | 'fingerprint'
  > & {
    task: Pick<FrozenExecution['task'], 'id' | 'scope'>;
    rows: readonly Pick<
      FrozenExecution['task'],
      'id' | 'scope' | 'verifyCommand'
    >[];
  };
  command: string;
  current: Pick<IntegrationCheckpoint, 'commit'>;
  completed: ReadonlySet<string>;
  commit: string;
  candidateBase: string;
}) {
  const {
    git,
    runner,
    root,
    path,
    repoPath,
    plan,
    current,
    commit,
    candidateBase,
    command,
    completed,
  } = input;
  await git.git(path, [
    'merge-base',
    '--is-ancestor',
    candidateBase,
    current.commit,
  ]);
  const changed = (
    await git.git(path, [
      'diff',
      '--no-renames',
      '--name-only',
      '-z',
      candidateBase,
      current.commit,
    ])
  )
    .split('\0')
    .filter(Boolean);
  if (changed.some(file => plan.task.scope?.includes(file)))
    throw Error('共享文件已变化，保留候选并等待定向重验。');
  const prior = plan.rows.flatMap(row => {
    const test = row.verifyCommand ?? '';
    const files = frozenTestFiles(test);
    return completed.has(row.id) &&
      files.length &&
      files.every(f => row.scope?.includes(f))
      ? [test]
      : [];
  });
  const checked = await git.verifyTree(
    path,
    root,
    current.commit,
    {ancestor: candidateBase, candidate: commit},
    cwd => runFrozenChecks(runner, cwd, repoPath, command, 120000, plan, prior),
  );
  if (
    checked.inputsChanged ||
    checked.result.exitCode !== 0 ||
    checked.result.timedOut
  )
    throw Error('集成复验失败：' + checked.result.stderr.slice(-1200));
  const tree = checked.tree;
  if (!tree) throw Error('缺少已复验的集成树。');
  const merged = await git.commitTask({
    repositoryRoot: path,
    tree,
    parent: current.commit,
    secondParent: commit,
    ref: 'refs/harnessless/integration/' + plan.fingerprint + '/' + tree,
    message: 'Integrate ' + plan.task.id,
  });
  return {
    commit: merged,
    tree,
    verification: {
      command,
      exitCode: 0,
      nodeScreenshotCommand: checked.result.nodeScreenshotCommand,
      output: checked.result.stdout.slice(-2000),
    },
  };
}
