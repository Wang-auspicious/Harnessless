import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {withOfflineNpmPreparation} from '../src/engines/scoped-npm-preparation.ts';
import {TaskGitCandidate} from '../src/engines/task-git-candidate.ts';
import {SandboxProcessRunner} from '../src/sandbox/process-runner.ts';

test('隔离验收从指定子目录准备依赖，构建产物不进入候选提交', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-hybrid-build-'));
  const repo = join(root, 'project');
  const checkouts = join(root, 'worktrees');
  const runner = new SandboxProcessRunner();
  const git = new TaskGitCandidate(runner);
  try {
    mkdirSync(repo);
    mkdirSync(checkouts);
    await git.git(repo, ['init', '-b', 'main']);
    const command =
      'npm --prefix "web ui" run build && npm --prefix=docs run build';
    for (const project of ['web ui', 'docs']) {
      const folder = join(repo, project);
      mkdirSync(folder);
      writeFileSync(
        join(folder, 'package.json'),
        JSON.stringify({private: true, scripts: {build: 'node build.mjs'}}),
      );
      writeFileSync(
        join(folder, 'build.mjs'),
        [
          "import {accessSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';",
          "accessSync('node_modules');",
          "mkdirSync('dist');",
          "writeFileSync('dist/index.txt', readFileSync('../source.txt'));",
        ].join('\n'),
      );
    }
    writeFileSync(join(repo, 'source.txt'), '基线');
    await git.git(repo, ['add', '.']);
    await git.git(repo, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@local',
      'commit',
      '-m',
      '基线',
    ]);
    const base = (await git.git(repo, ['rev-parse', 'HEAD'])).trim();
    writeFileSync(join(repo, 'source.txt'), '实际候选');
    await git.git(repo, ['add', 'source.txt']);
    const tree = (await git.git(repo, ['write-tree'])).trim();
    const logs: string[] = [];
    const check = await git.verifyTree(repo, checkouts, base, tree, checkout =>
      withOfflineNpmPreparation({
        worktree: checkout,
        verifyCommand: command,
        runner,
        timeoutMs: 30000,
        record: (_en, zh) => logs.push(zh),
        verify: async () => {
          const result = await runner.runCommandString(command, checkout);
          assert.equal(result.exitCode, 0, result.stderr);
          for (const folder of ['web ui', 'docs']) {
            assert.equal(
              readFileSync(join(checkout, folder, 'dist/index.txt'), 'utf8'),
              '实际候选',
            );
          }
          return result.exitCode;
        },
      }),
    );
    assert.deepEqual(check, {result: 0, inputsChanged: false});
    assert.ok(logs.some(text => text.includes('web ui/package.json SHA-256')));
    assert.ok(logs.some(text => text.includes('docs/package.json SHA-256')));
    for (const folder of ['web ui', 'docs']) {
      assert.equal(existsSync(join(repo, folder, 'node_modules')), false);
      assert.equal(existsSync(join(repo, folder, 'dist')), false);
    }
    const changed = await git.verifyTree(
      repo,
      checkouts,
      base,
      tree,
      async checkout => {
        writeFileSync(join(checkout, 'source.txt'), '构建写回了跟踪输入');
      },
    );
    assert.equal(changed.inputsChanged, true);
    assert.equal(readFileSync(join(repo, 'source.txt'), 'utf8'), '实际候选');
    assert.equal((await git.git(repo, ['write-tree'])).trim(), tree);
    assert.equal(
      (await git.git(repo, ['worktree', 'list', '--porcelain'])).match(
        /^worktree /gm,
      )?.length,
      1,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
