import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {dirname, join, relative, toNamespacedPath} from 'node:path';
import {test} from 'node:test';
import {TaskGitCandidate} from '../../src/main/git/task-git-candidate.ts';
import {pnpmOfflineStoreEnvironment} from '../../src/main/verification/sandbox/pnpm-offline-store.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';

test('Windows cross-volume verifier inherits the verified origin pnpm store only for offline install', async t => {
  const runner = new SandboxProcessRunner();
  const temp = realpathSync(tmpdir());
  const source = realpathSync(process.cwd());
  if (
    process.platform !== 'win32' ||
    statSync(temp, {bigint: true}).dev ===
      statSync(source, {bigint: true}).dev ||
    !runner.resolveExecutable('pnpm') ||
    !runner.resolveExecutable('npm')
  ) {
    t.skip(
      'requires pnpm and a Windows workspace on a different volume from its temp directory',
    );
    return;
  }
  const isolated = join(source, '.isolated');
  mkdirSync(isolated, {recursive: true});
  const originRoot = mkdtempSync(join(isolated, 'pnpm-cross-volume-'));
  const targetRoot = mkdtempSync(join(temp, 'forge-pnpm-cross-'));
  const repo = join(originRoot, 'repo');
  const store = join(originRoot, 'seed store');
  const originNpmrc = join(repo, '.npmrc');
  const oldPnpmHome = process.env.PNPM_HOME;
  const overridden = Object.entries(process.env).filter(([key]) =>
    /^(?:npm_config_store_dir|pnpm_store_dir)$/i.test(key),
  );
  for (const [key] of overridden) delete process.env[key];
  process.env.PNPM_HOME = join(targetRoot, 'pnpm-home');
  const server = createServer();
  const git = new TaskGitCandidate(runner);
  try {
    mkdirSync(repo);
    const pkg = join(originRoot, 'package');
    mkdirSync(pkg);
    const name = 'forge-cache-fixture-' + randomUUID();
    const version = '1.0.0';
    const metadata = {name, version, main: 'index.cjs'};
    writeFileSync(join(pkg, 'package.json'), JSON.stringify(metadata));
    writeFileSync(
      join(pkg, 'index.cjs'),
      'module.exports = "cached locally";\n',
    );
    const packed = await runner.run({
      executable: 'npm',
      args: ['pack', '--offline', '--ignore-scripts', '--json', pkg],
      cwd: originRoot,
      timeoutMs: 20_000,
    });
    assert.equal(packed.exitCode, 0, packed.stderr);
    const tarballName = name + '-' + version + '.tgz';
    const tarball = readFileSync(join(originRoot, tarballName));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const registry = 'http://127.0.0.1:' + address.port + '/';
    const artifact = '/' + name + '/-/' + tarballName;
    const integrity =
      'sha512-' + createHash('sha512').update(tarball).digest('base64');
    server.on('request', (request, response) => {
      if (request.url === artifact) {
        response.setHeader('Content-Type', 'application/octet-stream');
        response.end(tarball);
      } else if (request.url === '/' + name) {
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({
            name,
            versions: {
              [version]: {
                ...metadata,
                dist: {tarball: registry.slice(0, -1) + artifact, integrity},
              },
            },
            'dist-tags': {latest: version},
          }),
        );
      } else {
        response.writeHead(404).end();
      }
    });
    writeFileSync(
      join(repo, 'package.json'),
      JSON.stringify({
        name: 'probe-project',
        private: true,
        dependencies: {[name]: version},
      }),
    );
    const config =
      'store-dir=' +
      store.replace(/\\/g, '/') +
      '\nregistry=' +
      registry +
      '\n';
    writeFileSync(originNpmrc, config);
    const seeded = await runner.run({
      executable: 'pnpm',
      args: ['install', '--ignore-scripts', '--no-frozen-lockfile'],
      cwd: repo,
      timeoutMs: 45_000,
    });
    assert.equal(seeded.exitCode, 0, seeded.stderr || seeded.stdout);
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve())),
    );
    const lock = readFileSync(join(repo, 'pnpm-lock.yaml'));
    assert.ok(lock.includes(name));
    writeFileSync(
      join(repo, 'verify.cjs'),
      'const assert = require("node:assert/strict");\n' +
        'assert.equal(require(' +
        JSON.stringify(name) +
        '), "cached locally");\n' +
        'assert.equal(process.env.npm_config_store_dir, undefined);\n' +
        'console.log("cache-gate-passed");\n',
    );
    await git.git(repo, ['init', '-b', 'main']);
    writeFileSync(originNpmrc, 'registry=' + registry + '\n');
    await git.git(repo, [
      'add',
      '--',
      '.npmrc',
      'package.json',
      'pnpm-lock.yaml',
      'verify.cjs',
    ]);
    await git.git(repo, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@local',
      'commit',
      '-m',
      'baseline',
    ]);
    writeFileSync(originNpmrc, config);
    const base = (await git.git(repo, ['rev-parse', 'HEAD'])).trim();
    const tree = (await git.git(repo, ['rev-parse', 'HEAD^{tree}'])).trim();
    const command =
      'pnpm install --offline --frozen-lockfile && node verify.cjs';
    const useStore = {repositoryRoot: repo};

    const missing = await git.verifyTree(
      repo,
      targetRoot,
      base,
      tree,
      checkout => runner.runCommandString(command, checkout, 30_000),
    );
    assert.notEqual(missing.result.exitCode, 0);
    assert.match(
      missing.result.stdout + missing.result.stderr,
      /ERR_PNPM_NO_OFFLINE_TARBALL/,
    );
    assert.doesNotMatch(missing.result.stdout, /cache-gate-passed/);

    const inherited = await git.verifyTree(
      repo,
      targetRoot,
      base,
      tree,
      async checkout => {
        assert.notEqual(
          statSync(repo, {bigint: true}).dev,
          statSync(checkout, {bigint: true}).dev,
        );
        return runner.runCommandString(
          command,
          checkout,
          30_000,
          [],
          undefined,
          useStore,
        );
      },
    );
    assert.equal(
      inherited.result.exitCode,
      0,
      inherited.result.stderr || inherited.result.stdout,
    );
    assert.match(inherited.result.stdout, /cache-gate-passed/);
    assert.equal(inherited.inputsChanged, false);
    assert.deepEqual(readFileSync(join(repo, 'pnpm-lock.yaml')), lock);
    assert.equal(readFileSync(originNpmrc, 'utf8'), config);
    assert.equal(process.env.npm_config_store_dir, undefined);

    const custom = join(targetRoot, 'explicit cold store').replace(/\\/g, '/');
    const explicit = await git.verifyTree(
      repo,
      targetRoot,
      base,
      tree,
      checkout =>
        runner.runCommandString(
          'pnpm install --offline --frozen-lockfile --store-dir="' +
            custom +
            '"',
          checkout,
          30_000,
          [],
          undefined,
          useStore,
        ),
    );
    assert.match(
      explicit.result.stdout + explicit.result.stderr,
      /ERR_PNPM_NO_OFFLINE_TARBALL/,
    );

    const targetConfig = await git.verifyTree(
      repo,
      targetRoot,
      base,
      tree,
      async checkout => {
        const file = join(checkout, '.npmrc');
        const overrides =
          'store-dir=' + custom + '\nregistry=' + registry + '\n';
        const initial = readFileSync(file);
        assert.equal(initial.toString('utf8').trim(), 'registry=' + registry);
        writeFileSync(file, overrides);
        try {
          return await runner.runCommandString(
            command,
            checkout,
            30_000,
            [],
            undefined,
            useStore,
          );
        } finally {
          assert.equal(readFileSync(file, 'utf8'), overrides);
          writeFileSync(file, initial);
        }
      },
    );
    assert.match(
      targetConfig.result.stdout + targetConfig.result.stderr,
      /ERR_PNPM_NO_OFFLINE_TARBALL/,
    );

    process.env.npm_config_store_dir = custom;
    try {
      const explicitEnvironment = await git.verifyTree(
        repo,
        targetRoot,
        base,
        tree,
        checkout =>
          runner.runCommandString(
            command,
            checkout,
            30_000,
            [],
            undefined,
            useStore,
          ),
      );
      assert.match(
        explicitEnvironment.result.stdout + explicitEnvironment.result.stderr,
        /ERR_PNPM_NO_OFFLINE_TARBALL/,
      );
      assert.equal(process.env.npm_config_store_dir, custom);
    } finally {
      delete process.env.npm_config_store_dir;
    }

    writeFileSync(
      originNpmrc,
      'store-dir=relative-cache\nregistry=' + registry + '\n',
    );
    const relativeCache = await git.verifyTree(
      repo,
      targetRoot,
      base,
      tree,
      checkout =>
        runner.runCommandString(
          command,
          checkout,
          30_000,
          [],
          undefined,
          useStore,
        ),
    );
    assert.match(
      relativeCache.result.stdout + relativeCache.result.stderr,
      /ERR_PNPM_NO_OFFLINE_TARBALL/,
    );
    assert.equal(existsSync(join(repo, 'relative-cache')), false);
    const registered = await git.git(repo, ['worktree', 'list', '--porcelain']);
    assert.equal(registered.match(/^worktree /gm)?.length, 1);
  } finally {
    if (server.listening)
      await new Promise<void>(resolve => server.close(() => resolve()));
    if (oldPnpmHome === undefined) delete process.env.PNPM_HOME;
    else process.env.PNPM_HOME = oldPnpmHome;
    for (const [key, value] of overridden) process.env[key] = value;
    const owned: ReadonlyArray<readonly [string, string]> = [
      [originRoot, isolated],
      [targetRoot, temp],
    ];
    for (const [path, parent] of owned) {
      if (!existsSync(path)) continue;
      assert.equal(
        relative(realpathSync(parent), dirname(realpathSync(path))),
        '',
      );
      await rm(toNamespacedPath(path), {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 200,
      });
    }
  }
});

test('same-volume, non-install, and non-offline commands do not query a pnpm store', async () => {
  const temp = realpathSync(tmpdir());
  const source = realpathSync(process.cwd());
  for (const scenario of [
    {executable: 'pnpm', args: ['install', '--offline'], repositoryRoot: temp},
    {
      executable: 'pnpm',
      args: ['install', '--prefer-offline'],
      repositoryRoot: source,
    },
    {
      executable: 'node',
      args: ['pnpm', 'install', '--offline'],
      repositoryRoot: source,
    },
    {
      executable: 'pnpm',
      args: ['exec', 'install', '--offline'],
      repositoryRoot: source,
    },
    {
      executable: 'pnpm',
      args: ['install', '--offline', '--no-offline'],
      repositoryRoot: source,
    },
    {
      executable: 'pnpm',
      args: ['install', '--', '--offline'],
      repositoryRoot: source,
    },
  ]) {
    assert.equal(
      await pnpmOfflineStoreEnvironment({
        ...scenario,
        checkout: temp,
        resolveLauncher: () =>
          assert.fail('this case must not resolve a launcher'),
        probe: async () =>
          assert.fail('this case must not probe or transfer a store'),
      }),
      undefined,
    );
  }
});
