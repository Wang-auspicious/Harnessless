import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {withOfflineNpmPreparation} from '../../src/main/git/scoped-npm-preparation.ts';
import {TaskGitCandidate} from '../../src/main/git/task-git-candidate.ts';
import {observeScopedFiles} from '../../src/main/git/scoped-file-observer.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';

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
    await git.git(repo, ['config', 'core.longpaths', 'false']);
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
    const sharedCache = join(root, 'shared-cache');
    mkdirSync(sharedCache);
    writeFileSync(join(sharedCache, 'preserve.txt'), '保留外部依赖缓存');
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
          const assets = join(
            checkout,
            'web ui',
            'dist',
            ...Array(8).fill('ordinary-generated-component-assets'),
          );
          mkdirSync(assets, {recursive: true});
          writeFileSync(join(assets, 'metadata.json'), '{}');
          symlinkSync(
            sharedCache,
            join(assets, 'shared'),
            process.platform === 'win32' ? 'junction' : 'dir',
          );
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
    let preserved = '';
    const changed = await git.verifyTree(
      repo,
      checkouts,
      base,
      tree,
      async checkout => {
        preserved = checkout;
        writeFileSync(join(checkout, 'source.txt'), '构建写回了跟踪输入');
      },
    );
    assert.equal(changed.inputsChanged, true);
    assert.equal(
      readFileSync(join(preserved, 'source.txt'), 'utf8'),
      '构建写回了跟踪输入',
    );
    assert.equal(
      (await git.git(preserved, ['rev-parse', 'HEAD'])).trim(),
      base,
    );
    await git.git(preserved, ['read-tree', '--reset', '-u', base]);
    await git.git(repo, ['worktree', 'remove', '--', preserved]);
    assert.equal(readFileSync(join(repo, 'source.txt'), 'utf8'), '实际候选');
    assert.deepEqual(readdirSync(checkouts), []);
    assert.equal(
      readFileSync(join(sharedCache, 'preserve.txt'), 'utf8'),
      '保留外部依赖缓存',
    );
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

test('包内构建输出可改变目录时间戳，授权源码写回仍会被识别', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-source-observer-'));
  const pkg = join(root, 'packages', 'ui');
  const source = join(pkg, 'src', 'component.ts');
  const paths = ['packages/ui/src/component.ts'];
  try {
    mkdirSync(join(pkg, 'src'), {recursive: true});
    writeFileSync(source, '初始值');
    const build = await observeScopedFiles(root, paths, async () => {
      mkdirSync(join(pkg, 'node_modules', 'renderer'), {recursive: true});
      writeFileSync(
        join(pkg, 'node_modules', 'renderer', 'index.js'),
        'module.exports = {};',
      );
    });
    assert.equal(build.touched, false);
    const rewrite = await observeScopedFiles(root, paths, async () => {
      writeFileSync(source, '临时更改');
      writeFileSync(source, '初始值');
    });
    assert.equal(rewrite.touched, true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('verifyTree 可捕获声明的生成产物并继续拦截对非生成源码的写回', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-generated-outputs-'));
  const repo = join(root, 'project');
  const checkouts = join(root, 'worktrees');
  const runner = new SandboxProcessRunner();
  const git = new TaskGitCandidate(runner);
  try {
    mkdirSync(repo);
    mkdirSync(checkouts);
    await git.git(repo, ['init', '-b', 'main']);
    writeFileSync(join(repo, 'source.txt'), 'v1');
    await git.git(repo, ['add', '.']);
    await git.git(repo, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@local',
      'commit',
      '-m',
      'init',
    ]);
    const base = (await git.git(repo, ['rev-parse', 'HEAD'])).trim();
    const tree = (await git.git(repo, ['write-tree'])).trim();
    const captured = await git.verifyTree(
      repo,
      checkouts,
      base,
      tree,
      async checkout => {
        mkdirSync(join(checkout, 'data'), {recursive: true});
        writeFileSync(join(checkout, 'data', 'out.json'), '{"ok":true}\n');
        return 0;
      },
      undefined,
      code => (code === 0 ? ['data/out.json'] : undefined),
    );
    assert.equal(captured.inputsChanged, false);
    assert.ok(captured.tree && captured.tree !== tree);
    const blob = await git.readTreeFile(
      repo,
      captured.tree!,
      'data/out.json',
      1024,
    );
    assert.equal(blob.toString('utf8'), '{"ok":true}\n');

    const tampered = await git.verifyTree(
      repo,
      checkouts,
      base,
      tree,
      async checkout => {
        mkdirSync(join(checkout, 'data'), {recursive: true});
        writeFileSync(join(checkout, 'data', 'out.json'), '{"ok":true}\n');
        writeFileSync(join(checkout, 'source.txt'), 'tampered');
        return 0;
      },
      undefined,
      code => (code === 0 ? ['data/out.json'] : undefined),
    );
    assert.equal(tampered.inputsChanged, true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
