import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import type {
  ISandboxProcessRunner,
  ProcessRunResult,
} from '../verification/sandbox/contracts.ts';
import {nodeExecutable} from '../verification/sandbox/node-host.ts';
import {TaskGitCandidate} from '../git/task-git-candidate.ts';
import {isFileInsideScope} from '../core/glob-scope.ts';

export interface WaveCompilerReceipt {
  command: string;
  cwd: string;
  exitCode: number;
  timedOut: boolean;
  output: string;
}
export interface FrozenContract {
  commitSha: string;
  treeSha: string;
  blobs: Readonly<Record<string, string>>;
  compilers: readonly WaveCompilerReceipt[];
  inputsChanged: boolean;
  passed: boolean;
  reason: string;
}
interface WaveRuntime {
  git: TaskGitCandidate;
  runner: ISandboxProcessRunner;
  worktree: string;
  worktreesRoot: string;
  signal?: AbortSignal;
}
async function tracked(git: TaskGitCandidate, cwd: string, ref: string) {
  const rows = (await git.git(cwd, ['ls-tree', '-r', '-z', ref]))
    .split('\0')
    .filter(Boolean);
  return rows.flatMap(row => {
    const tab = row.indexOf('\t'),
      [mode, type, blob] = row.slice(0, tab).split(' ');
    return type === 'blob' && ['100644', '100755'].includes(mode ?? '') && blob
      ? [{path: row.slice(tab + 1), blob}]
      : [];
  });
}
export function detectContractPaths(files: readonly string[]) {
  return files.filter(p =>
    /(?:^|\/)(?:contracts?|types|tokens)\/|(?:^|\/)(?:openapi|schema|design[-_.]?tokens|contracts?|types)\.(?:ya?ml|json|sql|[cm]?[jt]sx?|go)$/i.test(
      p,
    ),
  );
}
const measured = (
  cmd: string,
  cwd: string,
  r: ProcessRunResult,
): WaveCompilerReceipt => ({
  command: cmd,
  cwd,
  exitCode: r.exitCode,
  timedOut: r.timedOut,
  output: [r.stdout, r.stderr].filter(Boolean).join('\n').slice(-1800),
});
async function compile(
  ctx: WaveRuntime,
  cwd: string,
  files: readonly string[],
) {
  const receipts: WaveCompilerReceipt[] = [];
  for (const p of files.filter(p => /(^|\/)go\.mod$/.test(p))) {
    const dir = dirname(p);
    const r = await ctx.runner.run({
      executable: 'go',
      args: ['build', './...'],
      cwd: join(cwd, dir),
      signal: ctx.signal,
      timeoutMs: 120000,
      extraEnv: {
        CGO_ENABLED: '0',
        GOTOOLCHAIN: 'local',
        GOWORK: 'off',
        GOPROXY: 'off',
        GOSUMDB: 'off',
      },
    });
    receipts.push(measured('go build ./...', dir, r));
  }
  const projects = files.filter(p => /(^|\/)tsconfig\.json$/.test(p));
  if (projects.length) {
    const require = createRequire(join(cwd, 'package.json'));
    let binary: string | undefined;
    try {
      binary = require.resolve('typescript/bin/tsc');
    } catch {
      try {
        binary = createRequire(import.meta.url).resolve('typescript/bin/tsc');
      } catch {
        /* Report the missing compiler through the process runner. */
      }
    }
    for (const p of projects) {
      const args = [
        '--project',
        p,
        '--strict',
        '--noEmit',
        '--pretty',
        'false',
      ];
      const r = await ctx.runner.run({
        executable: binary ? nodeExecutable() : 'tsc',
        args: binary ? [binary, ...args] : args,
        cwd,
        signal: ctx.signal,
        timeoutMs: 120000,
      });
      receipts.push(measured('tsc ' + args.join(' '), '.', r));
    }
  }
  return receipts;
}
export async function sealWaveZero(
  ctx: WaveRuntime,
  paths: readonly string[],
): Promise<FrozenContract> {
  const head = (await ctx.git.git(ctx.worktree, ['rev-parse', 'HEAD'])).trim();
  const tree = (
    await ctx.git.git(ctx.worktree, ['rev-parse', 'HEAD^{tree}'])
  ).trim();
  const files = await tracked(ctx.git, ctx.worktree, head);
  const selected = paths.length
    ? files.filter(f => isFileInsideScope(f.path, paths)).map(f => f.path)
    : detectContractPaths(files.map(f => f.path));
  const blobs = Object.fromEntries(
    files.filter(f => selected.includes(f.path)).map(f => [f.path, f.blob]),
  );
  if (!selected.length)
    return {
      commitSha: head,
      treeSha: tree,
      blobs,
      compilers: [],
      inputsChanged: false,
      passed: false,
      reason: 'no_contract_files',
    };
  const run = await ctx.git.verifyTree(
    ctx.worktree,
    ctx.worktreesRoot,
    head,
    tree,
    cwd =>
      compile(
        ctx,
        cwd,
        files.map(f => f.path),
      ),
  );
  const passed =
    run.result.length > 0 &&
    !run.inputsChanged &&
    run.result.every(r => r.exitCode === 0 && !r.timedOut);
  return {
    commitSha: head,
    treeSha: tree,
    blobs,
    compilers: run.result,
    inputsChanged: run.inputsChanged,
    passed,
    reason: passed
      ? 'compiled_frozen_contract'
      : !run.result.length
        ? 'no_supported_compiler'
        : 'contract_compilation_failed',
  };
}
export async function contractStillFrozen(
  ctx: WaveRuntime,
  seal: FrozenContract,
  head: string,
) {
  if (!seal.passed || !Object.keys(seal.blobs).length) return false;
  try {
    await ctx.git.git(ctx.worktree, [
      'merge-base',
      '--is-ancestor',
      seal.commitSha,
      head,
    ]);
  } catch {
    return false;
  }
  const current = new Map(
    (await tracked(ctx.git, ctx.worktree, head)).map(f => [f.path, f.blob]),
  );
  return Object.entries(seal.blobs).every(
    ([path, id]) => current.get(path) === id,
  );
}

export async function verifyIntegration(
  ctx: WaveRuntime,
  base: string,
  candidates: readonly string[],
  seal: FrozenContract,
) {
  const ref = 'refs/chief/integrations/' + randomUUID();
  const tree = (
    await ctx.git.git(ctx.worktree, ['rev-parse', base + '^{tree}'])
  ).trim();
  let prepared = '';
  try {
    const assembled = await ctx.git.verifyTree(
      ctx.worktree,
      ctx.worktreesRoot,
      base,
      tree,
      async cwd => {
        const merge = await ctx.runner.run({
          executable: 'git',
          args: [
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'user.name=Chief',
            '-c',
            'user.email=chief@localhost',
            'cherry-pick',
            '--no-commit',
            ...candidates,
          ],
          cwd,
          timeoutMs: 60000,
          signal: ctx.signal,
        });
        const conflictFiles = (
          await ctx.git.git(cwd, [
            'diff',
            '--name-only',
            '--diff-filter=U',
            '-z',
          ])
        )
          .split('\0')
          .filter(Boolean);
        if (merge.exitCode || merge.timedOut)
          return {
            state: 'conflict',
            conflictFiles,
            merge: measured('git cherry-pick --no-commit', '.', merge),
            commitSha: null,
          };
        const integratedTree = (await ctx.git.git(cwd, ['write-tree'])).trim();
        prepared = (
          await ctx.git.git(cwd, [
            '-c',
            'user.name=Chief',
            '-c',
            'user.email=chief@localhost',
            'commit-tree',
            integratedTree,
            '-p',
            base,
            '-m',
            'Integrate scoped worker candidates',
          ])
        ).trim();
        await ctx.git.git(cwd, ['update-ref', ref, prepared]);
        return {
          state: 'assembled',
          conflictFiles,
          merge: measured('git cherry-pick --no-commit', '.', merge),
          commitSha: prepared,
        };
      },
      result => result.commitSha,
    );
    if (assembled.inputsChanged && assembled.result.commitSha)
      throw Error('Integration changed after the commit was saved.');
    if (!assembled.result.commitSha)
      return {
        ...assembled.result,
        passed: false,
        compilers: [],
        contractTests: [],
      };
    const files = await tracked(ctx.git, ctx.worktree, prepared);
    const frozen = await contractStillFrozen(ctx, seal, prepared);
    const target = (
      await ctx.git.git(ctx.worktree, ['rev-parse', prepared + '^{tree}'])
    ).trim();
    const checked = await ctx.git.verifyTree(
      ctx.worktree,
      ctx.worktreesRoot,
      prepared,
      target,
      async cwd => {
        const compilers = await compile(
          ctx,
          cwd,
          files.map(f => f.path),
        );
        const contractTests: WaveCompilerReceipt[] = [];
        if (
          frozen &&
          compilers.length &&
          compilers.every(c => c.exitCode === 0 && !c.timedOut)
        ) {
          for (const {path} of files.filter(f =>
            /(^|\/)package\.json$/.test(f.path),
          )) {
            const scripts = JSON.parse(
              readFileSync(join(cwd, path), 'utf8'),
            ).scripts;
            const script = [
              'test:contract',
              'verify:contract',
              'test:contracts',
              'verify:contracts',
            ].find(k => typeof scripts?.[k] === 'string');
            if (script) {
              const dir = dirname(path);
              contractTests.push(
                measured(
                  'npm run ' + script,
                  dir,
                  await ctx.runner.runCommandString(
                    'npm run ' + script,
                    join(cwd, dir),
                    120000,
                    [],
                    ctx.signal,
                    {repositoryRoot: ctx.worktree},
                  ),
                ),
              );
            }
          }
          for (const {path} of files.filter(f => f.path.endsWith('_test.go'))) {
            const names = [
              ...readFileSync(join(cwd, path), 'utf8').matchAll(
                /^func (Test\w*Contract\w*)\(/gm,
              ),
            ].map(m => m[1]!);
            if (!names.length) continue;
            const args = [
              'test',
              '-count=1',
              '-run',
              '^(' + names.join('|') + ')$',
              '.',
            ];
            const dir = dirname(path);
            contractTests.push(
              measured(
                'go ' + args.join(' '),
                dir,
                await ctx.runner.run({
                  executable: 'go',
                  args,
                  cwd: join(cwd, dir),
                  signal: ctx.signal,
                  timeoutMs: 120000,
                  extraEnv: {
                    CGO_ENABLED: '0',
                    GOWORK: 'off',
                    GOPROXY: 'off',
                    GOSUMDB: 'off',
                    GOTOOLCHAIN: 'local',
                  },
                }),
              ),
            );
          }
        }
        return {compilers, contractTests};
      },
    );
    const actual = [
      ...checked.result.compilers,
      ...checked.result.contractTests,
    ];
    const passed =
      frozen &&
      !checked.inputsChanged &&
      !!checked.result.compilers.length &&
      !!checked.result.contractTests.length &&
      actual.every(r => r.exitCode === 0 && !r.timedOut);
    return {
      ...assembled.result,
      ...checked.result,
      frozen,
      inputsChanged: checked.inputsChanged,
      passed,
    };
  } finally {
    if (prepared)
      await ctx.git.git(ctx.worktree, ['update-ref', '-d', ref, prepared]);
  }
}
