import {execFileSync} from 'node:child_process';
import {
  extractIntentKeywords,
  parseFileImportsAndExports,
} from '../../core/codebase-probe.ts';
import type {RepositoryEntry} from '../../../shared/types.ts';

export function gitRead(cwd: string, args: readonly string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 2_000_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      env: {...process.env, GIT_OPTIONAL_LOCKS: '0'},
    });
  } catch {
    return null;
  }
}

export interface SourceBaseline {
  repoId: string;
  revision: string | null;
  files: readonly string[];
  sourceFiles: number;
  uncommittedPaths: readonly string[];
  excerpts: readonly {
    ref: string;
    text: string;
    imports: readonly string[];
    exports: readonly string[];
  }[];
  inspected: boolean;
}

const sourceExtension = /\.(?:py|[cm]?[jt]sx?)$/i;
const codeExtension =
  /\.(?:py|[cm]?[jt]sx?|go|rs|java|rb|cs|php|swift|cpp|c|kt|vue|svelte)$/i;
const privatePath =
  /(?:^|\/)(?:\.[^/]+|[^/]*(?:secret|credential|token|password)[^/]*)(?:\/|$)/i;
const manifests =
  /(?:^|\/)(?:package\.json|pyproject\.toml|pytest\.ini|requirements\.txt|(?:jest|vitest|playwright)\.config\.[cm]?[jt]s)$/;

export function inspectSource(
  repo: RepositoryEntry,
  anchors: readonly string[],
  revision?: string,
): SourceBaseline {
  const cwd = repo.localPath;
  const ownsWorktree =
    gitRead(cwd, ['rev-parse', '--show-prefix'])?.trim() === '';
  const base = ownsWorktree
    ? (revision ??
      (
        gitRead(cwd, [
          'rev-parse',
          '--verify',
          '--end-of-options',
          repo.defaultBranch,
        ]) ?? gitRead(cwd, ['rev-parse', '--verify', 'HEAD'])
      )?.trim() ??
      null)
    : null;
  const tree =
    base && gitRead(cwd, ['ls-tree', '-r', '--name-only', '-z', base]);
  const files = tree ? tree.split('\0').filter(Boolean) : [];
  const sourceFiles = files.filter(path => codeExtension.test(path)).length;
  const hints = anchors
    .flatMap(anchor => extractIntentKeywords(anchor))
    .slice(0, 75);
  const selected = files
    .filter(
      path =>
        !privatePath.test(path) &&
        (sourceExtension.test(path) || manifests.test(path)),
    )
    .map(path => ({
      path,
      score:
        (manifests.test(path) ? 6 : 0) +
        (/(?:^|\/)(?:tests?|e2e|__tests__)\//.test(path) ? 3 : 0) +
        hints.filter(hint => path.toLowerCase().includes(hint)).length,
    }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 12);
  const excerpts = selected.flatMap(({path}) => {
    const text = gitRead(cwd, ['show', base + ':' + path]);
    return text
      ? [
          {
            ref: 'source/' + repo.id + '/' + path,
            text: text.slice(0, 1800),
            ...parseFileImportsAndExports(path, text),
          },
        ]
      : [];
  });
  const status = ownsWorktree
    ? gitRead(cwd, [
        'status',
        '--porcelain=v1',
        '--untracked-files=normal',
        '-z',
      ])
    : null;
  return {
    repoId: repo.id,
    revision: base,
    files: files.slice(0, 400),
    sourceFiles,
    uncommittedPaths: status?.split('\0').filter(Boolean).slice(0, 30) ?? [],
    excerpts,
    inspected: !base || typeof tree === 'string',
  };
}
