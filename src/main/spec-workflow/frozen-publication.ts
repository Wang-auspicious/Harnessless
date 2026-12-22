import type {VerifiedEngineeringEdit} from '../../shared/workspace-suite-types.ts';
import {sha256Text} from '../core/canonical-json.ts';
import type {TaskGitCandidate} from '../git/task-git-candidate.ts';
import {
  directoryIdentity,
  matchesProject,
} from '../persistence/project-identity.ts';
import type {IntegrationCheckpoint} from './frozen-execution.ts';
import {
  permittedBuildPath,
  projectFilesCurrent,
  readLocalSource,
} from './local-task-files.ts';
import {publishLocalSources} from './local-task-source.ts';
import {isSafeRelativeFilePath} from './scoped-file-path.ts';

export interface FrozenPublication {
  files: Record<string, string>;
  complete: boolean;
}

const limit = 512 * 1024;
const lines = (s: string) => s.replace(/\r\n/g, '\n');
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function permitted(file: string) {
  return (
    permittedBuildPath(file) ||
    file === 'package.json' ||
    (isSafeRelativeFilePath(file) &&
      /^docs\/changes\/[^/]+\/verification\.md$/.test(file))
  );
}

export function publicationCurrent(
  root: string,
  publication: FrozenPublication,
) {
  return projectFilesCurrent(root, publication.files, permitted);
}

async function delta(
  git: TaskGitCandidate,
  root: string,
  base: string,
  tree: string,
) {
  if (!oid.test(base) || !oid.test(tree))
    throw Error('无效的项目基线或验证树。');
  const fields = (
    await git.git(root, [
      '--no-replace-objects',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-status',
      '-z',
      base,
      tree,
      '--',
    ])
  ).split('\0');
  if (fields.pop() !== '' || fields.length % 2)
    throw Error('无法核实完整文件列表。');
  const result = new Map<string, string>();
  for (let i = 0; i < fields.length; i += 2) {
    const file = fields[i + 1]!;
    const kind = fields[i]!;
    if (!permitted(file) || !['A', 'M'].includes(kind) || result.has(file))
      throw Error('不能将该路径或变更类型写入项目：' + file);
    result.set(file, kind);
  }
  return result;
}

// Older checkpoints only recorded the Git tree. Adopt matching files without writing across task scopes.
async function existingPublication(
  git: TaskGitCandidate,
  root: string,
  latest:
    Pick<IntegrationCheckpoint, 'origin' | 'tree' | 'workspace'> | undefined,
) {
  if (latest?.workspace) return latest.workspace;
  const publication: FrozenPublication = {files: {}, complete: true};
  if (!latest) return publication;
  for (const [file] of await delta(git, root, latest.origin, latest.tree)) {
    const source = readLocalSource(root, file, limit);
    if (source === null) {
      publication.complete = false;
      continue;
    }
    const before = (
      await git.readTreeFile(root, latest.tree, file, limit)
    ).toString('utf8');
    if (lines(source) === lines(before))
      publication.files[file] = sha256Text(source);
    else publication.complete = false;
  }
  return publication;
}

export async function prepareFrozenPublication(
  git: TaskGitCandidate,
  root: string,
  base: string,
  scope: readonly string[],
  candidate: Pick<
    VerifiedEngineeringEdit,
    'treeSha' | 'changedFiles' | 'verification'
  >,
  latest?: Pick<IntegrationCheckpoint, 'origin' | 'tree' | 'workspace'>,
) {
  const {treeSha: tree, changedFiles: paths} = candidate;
  const identity = directoryIdentity(root);
  if (!identity?.gitId) throw Error('无法核对已登记的项目目录。');
  if (!tree || !paths.length || candidate.verification.exitCode !== 0)
    throw Error('项目写入需要通过验证的候选。');
  const changed = await delta(git, root, base, tree);
  if (
    changed.size !== paths.length ||
    [...changed.keys()].some(
      file => !scope.includes(file) || !paths.includes(file),
    )
  )
    throw Error('项目写入与已验证的任务范围不一致。');
  const prior = await existingPublication(git, root, latest);
  const original = new Map<string, string | null>();
  const changes = new Map<string, string>();
  for (const [file, kind] of changed) {
    const content = (await git.readTreeFile(root, tree, file, limit)).toString(
      'utf8',
    );
    const local = readLocalSource(root, file, limit);
    original.set(file, local);
    if (local !== null && lines(local) === lines(content)) continue;
    const before =
      kind === 'A'
        ? null
        : (await git.readTreeFile(root, base, file, limit)).toString('utf8');
    if (
      local !== before &&
      (local === null || before === null || lines(local) !== lines(before))
    )
      throw Error('项目文件已被修改，保留用户版本和隔离候选：' + file);
    const crlf =
      local?.includes('\r\n') &&
      !lines(local).includes('\r') &&
      !/(^|[^\r])\n/.test(local);
    changes.set(file, crlf ? lines(content).replaceAll('\n', '\r\n') : content);
  }
  if (
    await git.git(root, [
      '--literal-pathspecs',
      'diff',
      '--cached',
      '--no-ext-diff',
      '--no-textconv',
      '--name-only',
      '-z',
      'HEAD',
      '--',
      ...paths,
    ])
  )
    throw Error('目标文件有已暂存的修改，保留原文件。');
  return (record: (workspace: FrozenPublication) => void) => {
    const current = directoryIdentity(root);
    if (!current || !matchesProject(current, identity, ''))
      throw Error('写入前项目目录发生变化。');
    if (!publicationCurrent(root, prior))
      throw Error('上游项目文件已改变，保留用户版本。');
    publishLocalSources(root, original, changes, limit, files => {
      const workspace = {
        files: {...prior.files, ...files},
        complete: prior.complete,
      };
      if (!publicationCurrent(root, workspace))
        throw Error('项目写入期间文件发生变化。');
      record(workspace);
    });
  };
}
