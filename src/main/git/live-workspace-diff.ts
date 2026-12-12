import {lstat, realpath, readFile} from 'node:fs/promises';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {ForgeError} from '../../shared/errors.ts';
import {decodeWorkspaceText} from '../../shared/workspace-text-preview.ts';
import {workspaceChangeStatus, workspaceGit} from './workspace-git.ts';

async function git(root: string, args: string[]) {
  return (await workspaceGit(root, ['--literal-pathspecs', ...args])).toString(
    'utf8',
  );
}

async function changedPaths(root: string) {
  const prefix = await git(root, ['rev-parse', '--show-prefix']).catch(
    error => {
      if (
        error.code === 128 &&
        /not a git repository/i.test(String(error.stderr))
      ) {
        return null;
      }
      throw error;
    },
  );
  if (prefix === null) {
    return null;
  }
  const base = prefix.replace(/\r?\n$/, '');
  const [output, head] = await Promise.all([
    git(root, ['status', '--porcelain=v1', '-z', '-uall', '--', '.']),
    git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(error => {
      if (error.code === 1) {
        return '';
      }
      throw error;
    }),
  ]);
  const records = output.split('\0');
  const paths = [];
  for (let index = 0; index < records.length; index++) {
    const entry = records[index] ?? '';
    if (entry.length < 4) {
      continue;
    }
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    const from = /[RC]/.test(xy) ? records[++index] : undefined;
    if (!path.startsWith(base)) {
      continue;
    }
    const previousPath = from?.startsWith(base)
      ? from.slice(base.length)
      : undefined;
    const status =
      xy.includes('R') && previousPath
        ? ('R' as const)
        : workspaceChangeStatus(xy);
    paths.push({path: path.slice(base.length), status, previousPath});
  }
  return {paths, head: head.trim()};
}

function changeStats(output: string) {
  const entries = output.split('\0');
  const stats = new Map<string, {added: number; removed: number}>();
  for (let index = 0; index < entries.length; index++) {
    const match = /^([^\t]+)\t([^\t]+)\t([\s\S]*)$/.exec(entries[index] ?? '');
    if (!match) {
      continue;
    }
    const [, added, removed, path] = match;
    if (!path) {
      index += 2;
    }
    const name = path || entries[index];
    if (name && added !== '-' && removed !== '-') {
      stats.set(name, {
        added: Number(added) || 0,
        removed: Number(removed) || 0,
      });
    }
  }
  return stats;
}

const diffOptions = [
  '--relative',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
];

const maxPreviewBytes = 8 * 1024 * 1024;
async function newFile(root: string, path: string) {
  const fullPath = resolve(root, path);
  const info = await lstat(fullPath);
  if (!info.isFile() || info.size > maxPreviewBytes) {
    return;
  }
  const [workspace, actual] = await Promise.all([
    realpath(root),
    realpath(fullPath),
  ]);
  const rel = relative(workspace, actual);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    return;
  }
  return decodeWorkspaceText(await readFile(actual));
}
function lineCount(text: string) {
  let count = 0;
  const newline = /\r\n?|\n/g;
  while (newline.test(text)) {
    count++;
  }
  return count + (text && !/[\r\n]$/.test(text) ? 1 : 0);
}

export async function listWorkspaceChanges(root: string) {
  const result = root ? await changedPaths(root) : null;
  if (!result) {
    return {isGitRepo: false, files: []};
  }
  const {paths, head} = result;
  const stats = changeStats(
    head && paths.length
      ? await git(root, [
          'diff',
          ...diffOptions,
          '--numstat',
          '-z',
          head,
          '--',
          '.',
        ])
      : '',
  );
  const files = [];
  for (const {path, status, previousPath} of paths) {
    let counts = stats.get(path);
    if (status === 'U' || (!head && status !== 'D')) {
      const text = await newFile(root, path).catch(() => undefined);
      if (text !== undefined) {
        counts = {added: lineCount(text), removed: 0};
      }
    }
    files.push({
      path,
      status,
      previousPath,
      added: counts?.added ?? null,
      removed: counts?.removed ?? null,
    });
  }
  return {isGitRepo: true, files};
}

export async function readWorkspaceChangePatch(
  root: string,
  path: string,
): Promise<string> {
  if (
    !root ||
    !path ||
    isAbsolute(path) ||
    path.split(/[\\/]/).includes('..')
  ) {
    return '';
  }
  const result = await changedPaths(root);
  const entry = result?.paths.find(changed => changed.path === path);
  if (!result || !entry) {
    throw new ForgeError('NOT_FOUND', '变更已失效，请刷新文件列表。', 404);
  }
  if (entry.status === 'U' || !result.head) {
    if (entry.status === 'D') {
      return '';
    }
    const text = await newFile(root, path);
    if (text === undefined) {
      throw new ForgeError(
        'VALIDATION_ERROR',
        '无法预览二进制文件或超过 8 MiB 的新文件。',
      );
    }
    if (!text) {
      return '';
    }
    const lines = text
      .replace(/\r\n?|\n/g, '\n')
      .replace(/\n$/, '')
      .split('\n');
    return [
      '@@ -0,0 +1,' + lines.length + ' @@',
      ...lines.map(line => '+' + line),
      ...(/[\r\n]$/.test(text) ? [] : ['\\ No newline at end of file']),
    ].join('\n');
  }
  const paths = entry.previousPath ? [entry.previousPath, path] : [path];
  return git(root, ['diff', ...diffOptions, result.head, '--', ...paths]);
}

export async function checkpointChanges(
  root: string,
  before: string,
  after: string,
) {
  if (
    ![before, after].every(sha => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha))
  ) {
    throw new ForgeError('VALIDATION_ERROR', '缺少有效的检查点提交。');
  }
  const trees = await git(root, [
    'rev-parse',
    before + '^{tree}',
    after + '^{tree}',
  ]);
  const [beforeTreeSha, afterTreeSha] = trees.trim().split(/\r?\n/);
  if (!beforeTreeSha || !afterTreeSha || beforeTreeSha === afterTreeSha) {
    return;
  }
  const args = [
    'diff',
    ...diffOptions,
    '--no-renames',
    '--numstat',
    '-z',
    beforeTreeSha,
    afterTreeSha,
    '--',
    '.',
  ];
  const diff = await git(root, [
    '-c',
    'diff.suppressBlankEmpty=false',
    'diff',
    '--patch',
    ...args.slice(1),
  ]).catch(error => {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return git(root, args);
    }
    throw error;
  });
  const cut = diff.indexOf('\0\0');
  const stats = (cut < 0 ? diff : diff.slice(0, cut))
    .split('\0')
    .filter(Boolean);
  const patches = cut < 0 ? [] : diff.slice(cut + 2).split(/\n(?=diff --git )/);
  const files = stats.map((stat, index) => {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(stat);
    if (!match) {
      throw new ForgeError('INTERNAL_ERROR', '无法读取检查点文件清单。');
    }
    const patch = patches[index] ?? '';
    const status: 'A' | 'D' | 'M' = /^new file mode /m.test(patch)
      ? 'A'
      : /^deleted file mode /m.test(patch)
        ? 'D'
        : 'M';
    return {
      path: match[3]!,
      added: Number(match[1]) || 0,
      removed: Number(match[2]) || 0,
      status,
      patch,
      patchUnavailable: cut < 0,
    };
  });
  return {beforeTreeSha, afterTreeSha, files};
}
