import {
  renderTaskPlan,
  taskPlanErrors,
} from '../../src/main/spec-workflow/task-plan.ts';
import {
  compactDataBuild,
  compactPlanIssues,
} from '../../src/main/spec-workflow/compact-acceptance.ts';
import {runFrozenChecks} from '../../src/main/spec-workflow/frozen-checks.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {parseTasksMarkdown} from '../../src/main/orchestration/spec-task-graph.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {linkSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {
  prepareFrozenPublication,
  publicationCurrent,
} from '../../src/main/spec-workflow/frozen-publication.ts';
import {join} from 'node:path';
import {withVerificationDirectory} from '../../src/main/verification/sandbox/verification-directory.ts';
import {readNodeScreenshots} from '../../src/main/verification/testing/run-acceptance.ts';
import {guardCandidatePatch} from '../../src/main/daemon/runtime-watchdog.ts';
import {
  bootstrapTaskIssues,
  initialPackageMatches,
  initialVerification,
  regressionMigration,
  taskDependencies,
  nodeTestFiles,
  frozenTestFiles,
} from '../../src/main/spec-workflow/initial-verification.ts';
import {summarizeSessionPlan} from '../../src/shared/session-plan-types.ts';
import {checkDraftDocument} from '../../src/main/spec-workflow/draft-document-gate.ts';
import {staleContracts} from '../../src/main/spec-workflow/review-scope.ts';
import {scopedTestCases} from '../../src/main/spec-workflow/frozen-execution.ts';
import {readAcceptancePlan} from '../../src/main/verification/testing/acceptance-plan.ts';
import {
  missingTestTitles,
  parseFileEdits,
} from '../../src/main/bots/scoped-bot-edit.ts';

test('a frozen regression migration can only replay explicitly named dependency checks before its own check', () => {
  const md = [
    '- [ ] **Task 1.1.1** Engine <!-- id:1.1.1 deps:- scope:a.js,tests/a.test.js verify:node --test tests/a.test.js -->',
    '- [ ] **Task 1.2.1** Migrate <!-- id:1.2.1 deps:1.1.1 scope:tests/b.test.js inputs:b.test.js,tests/a.test.js verify:node --test tests/a.test.js && node --test tests/b.test.js -->',
  ].join('\n');
  const target = (text: string) => {
    const rows = parseTasksMarkdown(text).tasks;
    return regressionMigration(
      rows[1]!,
      rows,
      taskDependencies(rows[1]!, rows),
    );
  };
  assert.equal(target(md), 'tests/b.test.js');
  assert.equal(target(md.replace('inputs:b.test.js,', 'inputs:')), undefined);
  assert.equal(target(md.replace('deps:1.1.1', 'deps:-')), undefined);
  assert.equal(
    target(
      md.replace(
        'verify:node --test tests/a.test.js -->',
        'verify:node --test tests/c.test.js -->',
      ),
    ),
    undefined,
  );
  assert.equal(target(md.replace(' && ', ' && echo OK && ')), undefined);
});

test('frozen repair evidence names the failed check without attributing earlier output to a later task', async () => {
  await withVerificationDirectory('task-check', async root => {
    const runner = new SandboxProcessRunner();
    const files = [
      'tests/base.test.mjs',
      'tests/module.test.mjs',
      'tests/consumer.test.mjs',
    ];
    const [first, second, last] = files.map(file => 'node --test ' + file);
    assert.ok(first && second && last);
    mkdirSync(join(root, 'tests'));
    for (const failure of [...files, undefined]) {
      for (const file of files) {
        writeFileSync(
          join(root, file),
          [
            "import test from 'node:test';",
            "import assert from 'node:assert/strict';",
            `test('verify ${file}', () => assert.equal(1, ${file === failure ? 2 : 1}));`,
          ].join('\n'),
        );
      }
      const result = await runFrozenChecks(
        runner,
        root,
        root,
        first,
        15000,
        {
          entry: {command: first, http: false},
          entryCard: '',
          taskTest: second,
        },
        [last],
      );
      assert.equal(result.exitCode, failure ? 1 : 0);
      if (!failure) {
        assert.equal(result.failedCheck, undefined);
        continue;
      }
      assert.ok(result.failedCheck);
      assert.equal(result.failedCheck.command, 'node --test ' + failure);
      assert.match(result.failedCheck.output, /ERR_ASSERTION/);
      for (const other of files.filter(f => f !== failure))
        assert.ok(!result.failedCheck.output.includes(other));
    }
  });
});

test('Node test output cannot attach screenshots outside the current isolated run or via a hard link', async () => {
  await withVerificationDirectory('node-proof', async root => {
    const dir = join(root, 'current run');
    mkdirSync(dir);
    const old = join(root, 'previous.png');
    const file = join(dir, 'browser.png');
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    writeFileSync(file, png, 'base64');
    writeFileSync(old, png, 'base64');
    const attach = (path: string) =>
      readNodeScreenshots(dir, 'ℹ 截图：' + path + '；结果：result.json');
    assert.equal(attach(file)[0]?.base64, png);
    assert.throws(() => attach(old), /隔离目录/);
    const linked = join(dir, 'linked.png');
    linkSync(old, linked);
    assert.throws(() => attach(linked), /独立文件/);
  });
});

test('bootstrap pins a deferred start script only to a frozen dependent source file', () => {
  const scope = ['package.json', 'src/math.mjs', 'tests/math.test.mjs'];
  const command = 'node --test tests/math.test.mjs';
  const card = '`start` 的值为 `node src/app.mjs`，`' + command + '`';
  const tasks = [
    `- [ ] **Task 1.1.1** Math <!-- id:1.1.1 deps:- scope:${scope.join(',')} verify:${command} -->`,
    '- [ ] **Task 1.1.2** App <!-- id:1.1.2 deps:1.1.1 scope:src/app.mjs -->',
  ].join('\n');
  const scripts = (md: string) =>
    initialVerification(md, scope, card, command)?.scripts;
  assert.deepEqual(scripts(tasks), {test: command, start: 'node src/app.mjs'});
  assert.deepEqual(scripts(tasks.replace('deps:1.1.1', 'deps:-')), {
    test: command,
  });
});

test('a standalone first task can only register its own unambiguous frozen Node test', () => {
  const scope = ['engine.js', 'tests/engine.test.js'];
  const task =
    '- [ ] **Task 1.1.1** Engine <!-- id:1.1.1 deps:- scope:engine.js,tests/engine.test.js -->';
  const command = 'node --test tests/engine.test.js';
  const card = '运行 `node --test tests/engine.test.js`。';
  const legacy = task + '\r\n  - CP-1 ' + card;
  const structured = task.replace(' -->', ' verify:' + command + ' -->');
  for (const text of [legacy, structured]) {
    assert.deepEqual(initialVerification(text, scope, card, command), {
      command: 'node --test tests/engine.test.js',
      http: false,
    });
  }
  const other = 'node --test tests/other.test.js';
  assert.equal(
    initialVerification(legacy, scope, card, command + ' && echo ok'),
    undefined,
  );
  assert.equal(
    initialVerification(legacy + '\n  - `' + other + '`', scope, card, command),
    undefined,
  );
  assert.equal(
    initialVerification(legacy.replace(command, other), scope, other, other),
    undefined,
  );
  assert.equal(
    initialVerification(
      task + '\n- [ ] **T2** Next <!-- deps:1.1.1 -->\n  - ' + card,
      scope,
      card,
      command,
    ),
    undefined,
  );
});

test('only an exact new root manifest can bootstrap future QA scripts', () => {
  const scope = ['package.json', 'server.mjs', 'public/index.html'];
  const tasks = [
    '<!-- stage: S1 | name: Entry -->',
    '- [ ] **Task 1.1.1** Serve <!-- id:1.1.1 parent:- deps:- owner:core-builder scope:package.json,server.mjs,public/index.html req:REQ-1 cp:cp1 verify:npm start -->',
    '- [ ] **Task 1.2.1** Test <!-- id:1.2.1 parent:- deps:1.1.1 owner:core-builder scope:tests/http.test.mjs,tests/browser.test.mjs req:REQ-1 cp:cp2 verify:npm test -->',
  ].join('\n');
  const card =
    '`start` `node server.mjs` PORT=0 127.0.0.1 `test` `test:browser`';
  const qa =
    '`node --test tests/http.test.mjs` and `node --test tests/browser.test.mjs`';
  const plan = initialVerification(tasks, scope, card, qa);
  assert.ok(plan?.http);
  const scripts = {
    start: 'node server.mjs',
    test: 'node --test tests/http.test.mjs',
    'test:browser': 'node --test tests/browser.test.mjs',
  };
  assert.deepEqual(plan.scripts, scripts);
  assert.ok(initialPackageMatches(JSON.stringify({scripts}), plan));
  for (const bad of [
    {...scripts, posttest: 'echo hi'},
    {...scripts, test: 'node --test'},
    {...scripts, start: 'npm install'},
    {...scripts, 'test:browser': scripts.test},
  ]) {
    assert.equal(
      initialPackageMatches(JSON.stringify({scripts: bad}), plan),
      false,
    );
  }
  assert.equal(
    initialVerification(tasks, scope, card, qa.replace('http', 'missing')),
    undefined,
  );
  assert.equal(
    initialVerification(tasks, scope, card, qa.replace('http', '../http')),
    undefined,
  );
  assert.equal(initialVerification(tasks, scope, card, ''), undefined);
  assert.deepEqual(nodeTestFiles('node --test a.test.mjs && echo OK'), []);
  const patch =
    'diff --git a/package.json b/package.json\nnew file mode 100644\n+' +
    JSON.stringify({scripts});
  assert.deepEqual(
    guardCandidatePatch(patch, ['package.json'], scope, 'engineer', true),
    [],
  );
  assert.ok(guardCandidatePatch(patch, ['package.json'], scope).length);
  assert.ok(
    guardCandidatePatch(
      patch.replace('new file mode 100644', 'index 123..456'),
      ['package.json'],
      scope,
      'engineer',
      true,
    ).length,
  );
  assert.ok(
    guardCandidatePatch(
      patch.replaceAll('/package.json', '/nested/package.json'),
      ['nested/package.json'],
      ['nested/package.json'],
      'engineer',
      true,
    ).length,
  );
});

test('steps never count as dispatches and pending dependencies are not ready', () => {
  const task = {
    id: 'build',
    code: 'build',
    phaseId: 'p',
    phaseTitle: 'phase',
    title: 'build',
    status: 'pending' as const,
    updatedAt: 'now',
  };
  const view = summarizeSessionPlan({
    sessionId: 's',
    channelId: 'c',
    updatedAt: 'now',
    source: 'spec_tasks',
    revision: 1,
    phases: [
      {
        id: 'p',
        title: 'phase',
        order: 1,
        tasks: [
          task,
          {...task, id: 'build/step-1', parentId: 'build'},
          {...task, id: 'ship', deps: ['build']},
        ],
      },
    ],
  });
  assert.deepEqual(
    [
      view.totalCount,
      view.phases[0]?.totalCount,
      view.readyCount,
      view.waitingCount,
      view.stepCount,
    ],
    [2, 2, 1, 1, 1],
  );
});

test(
  'a concurrent handoff tests both parents on an isolated tree and refuses shared scope',
  {timeout: 60000},
  async t => {
    const {mkdtempSync, writeFileSync, mkdirSync, rmSync} =
      await import('node:fs');
    const {join} = await import('node:path');
    const {tmpdir} = await import('node:os');
    const {TaskGitCandidate, VerificationCheckoutPending} =
      await import('../../src/main/git/task-git-candidate.ts');
    const {SandboxProcessRunner} =
      await import('../../src/main/verification/sandbox/process-runner.ts');
    const {integrateConcurrentTask} =
      await import('../../src/main/spec-workflow/frozen-integration.ts');
    const root = mkdtempSync(join(tmpdir(), 'handoff-'));
    t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 4}));
    const path = join(root, 'repo');
    mkdirSync(path);
    const runner = new SandboxProcessRunner();
    const git = new TaskGitCandidate(runner);
    const run = async (...args: string[]) => (await git.git(path, args)).trim();
    await run('init', '-b', 'harnessless/bootstrap');
    await run(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'base',
    );
    const candidateBase = await run('rev-parse', 'HEAD');
    const make = async (file: string, contents: string) => {
      writeFileSync(join(path, file), contents);
      await run('add', file);
      const tree = await run('write-tree');
      await run('read-tree', '--reset', '-u', candidateBase);
      return git.commitTask({
        repositoryRoot: path,
        tree,
        parent: candidateBase,
        ref: 'refs/harnessless/' + file,
        message: file,
      });
    };
    const current = await make(
      'a.test.mjs',
      "import {test} from 'node:test';import {accessSync} from 'node:fs';test('first',()=>accessSync('b.test.mjs'));",
    );
    const commit = await make(
      'b.test.mjs',
      "import {test} from 'node:test';import {accessSync} from 'node:fs';test('second',()=>accessSync('a.test.mjs'));",
    );
    const command = 'node --test b.test.mjs';
    const input = {
      git,
      runner,
      root,
      path,
      repoPath: path,
      command,
      candidateBase,
      commit,
      completed: new Set(['old', 'a']),
      current: {
        commit: current,
      },
      plan: {
        task: {scope: ['b.test.mjs'], id: 'b'},
        entry: undefined,
        entryCard: '',
        taskTest: command,
        fingerprint: 'test',
        rows: [
          {
            id: 'old',
            verifyCommand: 'node --test old.test.mjs',
            scope: ['old.test.mjs'],
          },
          {
            id: 'a',
            verifyCommand: 'node --test a.test.mjs',
            scope: ['a.test.mjs'],
          },
        ],
      },
    };
    const merged = await integrateConcurrentTask(input);
    assert.equal(
      await run('show', '-s', '--format=%P', merged.commit),
      current + ' ' + commit,
    );
    assert.match(merged.verification.output, /first/);
    assert.match(merged.verification.output, /second/);
    assert.doesNotMatch(merged.verification.output, /old\.test\.mjs/);
    const tree = await run('rev-parse', merged.commit + '^{tree}');
    await git.verifyTree(path, path, merged.commit, tree, async () => {
      const dirty = await run(
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
      );
      await assert.rejects(
        git.assertVerificationIdle(path, merged.commit, [dirty]),
        VerificationCheckoutPending,
      );
      await git.assertVerificationIdle(path, candidateBase, [dirty]);
      await git.assertVerificationIdle(path, merged.commit, [
        dirty,
        '?? extra',
      ]);
    });
    await git.assertVerificationIdle(path, merged.commit);
    assert.equal(await run('rev-parse', 'HEAD'), candidateBase);
    assert.equal(await run('status', '--porcelain'), '');
    await assert.rejects(
      integrateConcurrentTask({
        ...input,
        plan: {
          ...input.plan,
          task: {...input.plan.task, scope: ['a.test.mjs']},
        },
      }),
      /共享文件/,
    );
    const paths = ['a.test.mjs', 'b.test.mjs'];
    const verified = {
      treeSha: tree,
      changedFiles: paths,
      verification: merged.verification,
    };
    const publish = await prepareFrozenPublication(
      git,
      path,
      candidateBase,
      paths,
      verified,
    );
    assert.throws(
      () =>
        publish(() => {
          throw Error('receipt failed');
        }),
      /receipt failed/,
    );
    assert.equal(await run('status', '--porcelain'), '');
    publish(workspace => {
      assert.equal(workspace.complete, true);
      assert.equal(publicationCurrent(path, workspace), true);
      assert.deepEqual(Object.keys(workspace.files).sort(), paths);
    });
    assert.equal(await run('rev-parse', 'HEAD'), candidateBase);
    assert.equal(await run('diff', '--cached', '--name-only'), '');
    assert.match(readFileSync(join(path, paths[0]!), 'utf8'), /test\('first'/);
    const again = await prepareFrozenPublication(
      git,
      path,
      candidateBase,
      paths,
      verified,
    );
    writeFileSync(join(path, paths[1]!), 'user edit');
    assert.throws(
      () => again(() => assert.fail('stale publication')),
      /changed/,
    );
    assert.equal(readFileSync(join(path, paths[1]!), 'utf8'), 'user edit');
  },
);

test('frozen suites admit only exact test files and never forward shell fragments', () => {
  const unit = 'node --test tests/unit.test.mjs';
  const browser = 'npx playwright test tests/history.spec.mjs';
  assert.deepEqual(frozenTestFiles(unit + ' && ' + browser), [
    'tests/unit.test.mjs',
    'tests/history.spec.mjs',
  ]);
  for (const bad of [
    'npm install',
    'npx playwright test ../other.spec.js',
    'npx playwright test tests/../other.spec.js',
    browser + ' --config=other',
    browser + ';whoami',
    unit,
  ])
    assert.deepEqual(frozenTestFiles(unit + ' && ' + bad), []);
  assert.deepEqual(frozenTestFiles('python tests/test_word_pages.py'), [
    'tests/test_word_pages.py',
  ]);
  assert.deepEqual(
    frozenTestFiles(
      'python scripts/build_pages.py && python tests/check_pages.py',
    ),
    ['tests/check_pages.py'],
  );
  assert.deepEqual(frozenTestFiles('python scripts/build_pages.py'), []);
  assert.deepEqual(
    frozenTestFiles('python tests/test_word_pages.py;whoami'),
    [],
  );
});

test('a signed data build must reproduce its exclusive output before the scoped integration assertions run', async () => {
  const command = 'node build.cjs && node --test tests/data.test.cjs';
  const markdown = [
    '- [ ] **Task 1.1.1** Input <!-- id:1.1.1 deps:- owner:core-builder scope:read.cjs,tests/read.test.cjs verify:node --test tests/read.test.cjs -->',
    '- [ ] **Task 1.2.1** Output <!-- id:1.2.1 deps:1.1.1 owner:core-builder scope:build.cjs,data/out.json,tests/data.test.cjs generated:data/out.json verify:' +
      command +
      ' -->',
  ].join('\n');
  const read = (md: string) => {
    const rows = parseTasksMarkdown(md).tasks;
    return compactDataBuild(rows[1]!, rows);
  };
  const build = read(markdown);
  assert.equal(build?.output, 'data/out.json');
  assert.equal(
    read(markdown.replace(command, command + ' && node build.cjs')),
    undefined,
  );
  assert.equal(read(markdown.replace('deps:1.1.1', 'deps:-')), undefined);
  const locked = markdown.replace(
    'scope:read.cjs',
    'scope:package-lock.json,read.cjs',
  );
  assert.match(
    compactPlanIssues(locked, parseTasksMarkdown(locked).tasks).join('\n'),
    /package-lock\.json/,
  );
  await withVerificationDirectory('task-check', async root => {
    mkdirSync(join(root, 'tests'));
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'input.doc'), '42');
    writeFileSync(
      join(root, 'build.cjs'),
      "const fs=require('node:fs');fs.writeFileSync('data/out.json',JSON.stringify({n:+fs.readFileSync('input.doc','utf8')}));",
    );
    writeFileSync(
      join(root, 'tests/data.test.cjs'),
      "require('node:test')('generated value',()=>require('node:assert/strict').equal(require('../data/out.json').n,42));",
    );
    const output = join(root, 'data/out.json');
    const runner = new SandboxProcessRunner();
    const verify = () =>
      runFrozenChecks(runner, root, root, command, 15000, {
        entry: undefined,
        entryCard: '',
        taskTest: command,
        dataBuild: build,
      });
    writeFileSync(output, '{"n":42}');
    assert.equal((await verify()).exitCode, 0);
    writeFileSync(output, '{"n":42,"unverified":true}');
    await assert.rejects(verify, /Generated file differs/);
    assert.equal(readFileSync(output, 'utf8'), '{"n":42,"unverified":true}');
  });
});

test('a formal bootstrap cannot publish local-only builds or detach test owners during revision', () => {
  const plan = [
    '- [ ] **Task 1.1.1** First <!-- id:1.1.1 deps:- scope:package.json,src/a.mjs,tests/a.test.mjs verify:node --test tests/a.test.mjs -->',
    '- [ ] **Task 1.1.2** Page <!-- id:1.1.2 deps:1.1.1 scope:index.html,tests/b.spec.mjs verify:npx playwright test tests/b.spec.mjs -->',
    '- [ ] **Task 1.1.3** Guide <!-- id:1.1.3 deps:1.1.2 scope:README.md verify:node --test tests/a.test.mjs -->',
  ].join('\n');
  const check = (md: string, formal = true) =>
    bootstrapTaskIssues(md, parseTasksMarkdown(md).tasks, formal);
  assert.deepEqual(check(plan), []);
  const missing = plan.replace(
    'tests/b.spec.mjs -->',
    'tests/b.spec.mjs -->\n  - Connect <link rel="stylesheet" href="./theme.css">',
  );
  assert.match(check(missing).join(' '), /1\.1\.2.*theme\.css.*owner/);
  assert.deepEqual(
    check(missing.replace('scope:index.html,', 'scope:index.html,theme.css,')),
    [],
  );
  const asset = missing.replace(
    'href="./theme.css"',
    'href = "./assets/../theme.css?v=2#light"',
  );
  assert.match(
    check(
      asset.replace('scope:README.md', 'scope:README.md inputs:theme.css'),
    ).join(' '),
    /1\.1\.2.*theme\.css.*owner/,
  );
  const parallel = asset.replace(
    '- [ ] **Task 1.1.3** Guide',
    '- [ ] **Task 1.2.1** Styles <!-- id:1.2.1 deps:1.1.1 scope:theme.css,tests/theme.test.mjs verify:node --test tests/theme.test.mjs -->\n- [ ] **Task 1.1.3** Guide',
  );
  assert.match(check(parallel).join(' '), /1\.1\.2.*theme\.css.*1\.2\.1/);
  assert.deepEqual(
    check(parallel.replace('deps:1.1.1 scope:index', 'deps:1.2.1 scope:index')),
    [],
  );
  assert.deepEqual(
    check(
      parallel +
        '\n- [ ] **Task 2.1.1** Integrate <!-- id:2.1.1 deps:1.1.2,1.2.1 scope:src/app.mjs,tests/all.spec.mjs verify:npx playwright test tests/all.spec.mjs -->',
    ),
    [],
  );
  const server = plan.replace(
    'scope:index.html,tests/b.spec.mjs verify:npx playwright test tests/b.spec.mjs -->',
    'scope:src/worker.mjs,tests/b.test.mjs verify:node --test tests/b.test.mjs -->\n  - import {read} from "./storage.mjs";',
  );
  assert.match(check(server).join(' '), /1\.1\.2.*src\/storage\.mjs.*owner/);
  assert.deepEqual(check(server.replace('src/a.mjs,', 'src/storage.mjs,')), []);
  assert.deepEqual(check(server.replace('./storage.mjs', 'node:fs')), []);
  assert.deepEqual(
    check(
      asset.replace('./assets/../theme.css', 'https://example.org/theme.css'),
    ),
    [],
  );
  const lock = plan.replace('package.json,', 'package.json,package-lock.json,');
  assert.match(
    check(lock).join(' '),
    /1\.1\.1 cannot publish these paths: package-lock\.json/,
  );
  const config = plan.replace(
    'scope:index.html,',
    'scope:index.html,playwright.config.mjs,',
  );
  assert.match(
    check(config).join(' '),
    /1\.1\.2.*playwright\.config\.mjs.*tests\/b\.spec\.mjs.*protected/i,
  );
  const concurrent = plan.replace(
    'deps:1.1.2 scope:README.md',
    'deps:1.1.1 scope:index.html',
  );
  assert.match(check(concurrent).join(' '), /unordered writes to index.html/);
  assert.match(
    check(
      plan.replace('deps:1.1.2 scope:README.md', 'deps:1.1.3 scope:README.md'),
    ).join(' '),
    /dependency cycle/,
  );
  assert.match(
    check(
      concurrent.replace(
        'scope:index.html verify:',
        'scope:INDEX.html verify:',
      ),
    ).join(' '),
    /unordered writes/,
  );
  const singular = plan.replaceAll('tests/a.test.mjs', 'test/a.test.mjs');
  assert.deepEqual(check(singular), []);
  assert.match(
    check(singular.replace('test/a.test.mjs', 'tests/a.test.mjs')).join(' '),
    /cannot modify independent checks/,
  );
  const scripts = (s: string) =>
    check(plan.replace('\n', '\n  - ' + s + '\n')).join(' ');
  assert.match(
    scripts(
      'scripts.test 为 node --test tests/*.test.mjs，scripts.test:e2e 为 playwright test',
    ),
    /script aliases.*test:e2e.*exact first task/,
  );
  assert.match(scripts('scripts.start = node index.mjs'), /Quote the exact/);
  assert.equal(
    scripts('scripts.test = \x60node --test tests/a.test.mjs\x60'),
    '',
  );
  const local = plan
    .replace(
      'index.html,tests/b.spec.mjs',
      'scripts/build.mjs,scripts/check.mjs,dist/index.html generated:dist/index.html',
    )
    .replace(
      'npx playwright test tests/b.spec.mjs',
      'node scripts/build.mjs && node scripts/check.mjs',
    );
  assert.deepEqual(check(local, false), []);
  const errors = taskPlanErrors(parseTasksMarkdown(local), [], {
    markdown: local,
    formal: true,
  }).join(' ');
  assert.match(errors, /Remove generated metadata/);
  assert.doesNotMatch(errors, /needs a builder/);
  assert.match(check(local).join(' '), /1.1.2 needs a frozen test/);
  assert.match(
    check(plan.replace('index.html,', '')).join(' '),
    /1.1.2 has no product/,
  );
  assert.match(
    check(plan.replace('index.html,', 'index.html,package.json,')).join(' '),
    /Later tasks cannot replace/,
  );
  assert.match(
    check(plan.replace('index.html,', 'index.html,tests/other.test.js,')).join(
      ' ',
    ),
    /outside its exact/,
  );
  assert.match(
    check(
      plan.replace(
        'deps:1.1.2 scope:README.md verify:node --test tests/a.test.mjs',
        'deps:1.1.1 scope:README.md verify:npx playwright test tests/b.spec.mjs',
      ),
    ).join(' '),
    /1.1.3 needs a frozen test/,
  );
});

test('ordered Node test extensions keep all earlier checks and bind later assertions to the dependent owner', async () => {
  const file = 'tests/stream.test.mjs';
  const command = 'node --test ' + file;
  const card =
    '`start` `node app.mjs` `test` `npm run test:unit && npm run test:e2e` `test:unit` `node --test tests/app.test.mjs tests/stream.test.mjs` `test:e2e` `npx playwright test tests/ui.spec.mjs`';
  const markdown = [
    '- [ ] **Task 1.1.1** Entry <!-- id:1.1.1 deps:- owner:core-builder scope:package.json,app.mjs,tests/app.test.mjs verify:node --test tests/app.test.mjs -->',
    '  - ' + card,
    '- [ ] **Task 1.2.1** Stream <!-- id:1.2.1 deps:1.1.1 owner:core-builder req:REQ-01 scope:stream.mjs,tests/stream.test.mjs verify:node --test tests/stream.test.mjs -->',
    '- [ ] **Task 1.3.1** Codec <!-- id:1.3.1 deps:1.2.1 owner:core-builder req:REQ-02 scope:codec.mjs,tests/stream.test.mjs verify:node --test tests/stream.test.mjs -->',
    '- [ ] **Task 1.4.1** UI <!-- id:1.4.1 deps:1.3.1 owner:core-builder scope:ui.mjs,tests/ui.spec.mjs verify:npx playwright test tests/ui.spec.mjs -->',
  ].join('\n');
  const check = (text: string) =>
    initialVerification(
      text,
      ['package.json', 'app.mjs', 'tests/app.test.mjs'],
      card,
      'node --test tests/app.test.mjs',
    );
  assert.equal(
    check(markdown)?.scripts?.['test:unit'],
    'node --test tests/app.test.mjs tests/stream.test.mjs',
  );
  const rows = parseTasksMarkdown(markdown).tasks;
  assert.deepEqual(bootstrapTaskIssues(markdown, rows, true), []);
  const alias = 'tests/Stream.test.mjs';
  const aliased = markdown.replace(
    'codec.mjs,' + file + ' verify:' + command,
    'codec.mjs,' + alias + ' verify:node --test ' + alias,
  );
  assert.equal(
    initialVerification(
      aliased,
      ['package.json', 'app.mjs', 'tests/app.test.mjs'],
      card.replace(file, file + ' ' + alias),
      'node --test tests/app.test.mjs',
    ),
    undefined,
  );
  for (const unsafe of [
    markdown.replace('deps:1.2.1', 'deps:1.1.1'),
    markdown.replace('deps:1.1.1', 'deps:1.3.1'),
    markdown.replace(
      'deps:1.2.1 owner:core-builder',
      'deps:1.2.1 owner:qa-visual-verifier',
    ),
    markdown.replace(
      'codec.mjs,tests/stream.test.mjs verify:node --test tests/stream.test.mjs',
      'codec.mjs,tests/stream.test.mjs verify:node --test tests/other.test.mjs',
    ),
    markdown.replace(
      'codec.mjs,tests/stream.test.mjs verify:node --test tests/stream.test.mjs',
      'codec.mjs,tests/ui.spec.mjs verify:npx playwright test tests/ui.spec.mjs',
    ),
  ])
    assert.equal(check(unsafe), undefined);
  const titles = {'AC-01': 'reads frames', 'AC-02': 'round trips codec'};
  const {suites, criteria} = readAcceptancePlan(
    {
      criteria: [
        {
          id: 'AC-01',
          requirementId: 'REQ-01',
          taskId: '1.2.1',
          required: true,
          kind: 'functional',
          condition: 'Reads a complete frame.',
        },
        {
          id: 'AC-02',
          requirementId: 'REQ-02',
          taskId: '1.3.1',
          required: true,
          kind: 'integration',
          condition: 'Round trip retains all fields.',
        },
      ],
      policy: {
        schemaVersion: 2,
        tasks: {
          'Stream/Check': {
            framework: 'node',
            level: 'unit',
            files: [file],
            acceptanceCases: titles,
          },
        },
        integrationGroups: [],
      },
    },
    ['REQ-01', 'REQ-02'],
  );
  const scoped = (i: number, bindings = criteria, plan = rows) =>
    scopedTestCases(suites, command, plan[i]!.scope!, {
      rows: plan,
      task: plan[i]!,
      criteria: bindings,
    })[0];
  const mapped = (i: number, bindings = criteria, plan = rows) =>
    scoped(i, bindings, plan)?.acceptanceCases;
  assert.deepEqual(scoped(1)?.sharedSuite, {
    writers: ['1.2.1', '1.3.1'],
    assigned: ['AC-01'],
  });
  assert.deepEqual(scoped(2)?.sharedSuite, {
    writers: ['1.2.1', '1.3.1'],
    assigned: ['AC-02'],
  });
  assert.deepEqual(scoped(1)?.conditions, {
    'AC-01': 'Reads a complete frame.',
  });
  assert.deepEqual(scoped(2)?.conditions, {
    'AC-02': 'Round trip retains all fields.',
  });
  assert.equal(scoped(2, criteria.slice(0, 1))?.sharedSuite, undefined);
  assert.equal(
    scoped(
      2,
      criteria.map(c => ({...c, taskId: '1.3.1'})),
    )?.sharedSuite,
    undefined,
  );
  assert.equal(
    scoped(
      2,
      criteria,
      parseTasksMarkdown(markdown.replace('deps:1.2.1', 'deps:1.1.1')).tasks,
    )?.sharedSuite,
    undefined,
  );
  assert.deepEqual(mapped(1), {'AC-01': 'reads frames'});
  assert.deepEqual(mapped(2), titles);
  assert.deepEqual(mapped(1, criteria.slice(0, 1)), titles);
  assert.deepEqual(
    mapped(
      1,
      criteria,
      parseTasksMarkdown(markdown.replace('deps:1.2.1', 'deps:1.1.1')).tasks,
    ),
    titles,
  );
  assert.deepEqual(suites.get('Stream/Check')?.acceptanceCases, titles);
  await withVerificationDirectory('task-check', async root => {
    mkdirSync(join(root, 'tests'));
    writeFileSync(join(root, 'stream.mjs'), 'export const read = f => f.data;');
    const prefix = [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import {read} from '../stream.mjs';",
      "test('reads frames', () => assert.equal(read({data:42}),42));",
      '',
    ].join('\n');
    writeFileSync(join(root, file), prefix);
    const verify = () =>
      runFrozenChecks(new SandboxProcessRunner(), root, root, command, 15000, {
        entry: undefined,
        entryCard: '',
        taskTest: command,
      });
    const upstream = await verify();
    assert.equal(upstream.exitCode, 0);
    const full = scopedTestCases(suites, command, rows[2]!.scope!);
    const sources = new Map([[file, prefix]]);
    assert.deepEqual(
      missingTestTitles(full, sources).map(c => c.id),
      ['AC-02'],
    );
    const append =
      "\nimport {encode} from '../codec.mjs';\ntest('round trips codec', () => assert.equal(read(encode(45)),45));\n";
    const extend = parseFileEdits(
      JSON.stringify([{path: file, append}]),
      sources,
      false,
      true,
    );
    assert.ok('edits' in extend);
    assert.equal(extend.edits.get(file), prefix + append);
    assert.deepEqual(missingTestTitles(full, extend.edits), []);
    writeFileSync(
      join(root, 'codec.mjs'),
      'export const encode = data => ({data});',
    );
    writeFileSync(join(root, file), extend.edits.get(file)!);
    const integrated = await verify();
    assert.equal(integrated.exitCode, 0);
    assert.match(integrated.stdout, /reads frames/);
    assert.match(integrated.stdout, /round trips codec/);
    writeFileSync(
      join(root, 'stream.mjs'),
      'export const read = f => f.data === 42 ? 0 : f.data;',
    );
    assert.notEqual((await verify()).exitCode, 0);
  });
  const invalid = markdown
    .replace('deps:1.2.1', 'deps:1.1.1')
    .replace('`test:e2e` `', '`test:e2e` = `');
  const issues = bootstrapTaskIssues(
    invalid,
    parseTasksMarkdown(invalid).tasks,
    true,
  ).join('\n');
  assert.match(issues, /TEST_OWNERSHIP.*stream\.test\.mjs.*1\.2\.1.*1\.3\.1/);
  assert.doesNotMatch(issues, /Check browser file ownership/);
});

test('a delivery manifest covers every declared suite without expanding the bootstrap command', () => {
  const md = [
    '- [ ] **Task 1.1.1** Core <!-- id:1.1.1 deps:- scope:package.json,app.js,tests/core.test.js verify:node --test tests/core.test.js -->',
    '- [ ] **Task 1.2.1** UI <!-- id:1.2.1 deps:1.1.1 scope:ui.js,tests/ui.test.js verify:node --test tests/ui.test.js -->',
    '- [ ] **Task 1.3.1** Ship <!-- id:1.3.1 deps:1.2.1 scope:build.js,tests/ui.spec.js verify:npx playwright test tests/ui.spec.js -->',
  ].join('\n');
  const verify = 'node --test tests/core.test.js';
  const card =
    '\x60dev\x60 \x60start\x60 \x60node app.js\x60 \x60build\x60 \x60node build.js\x60 \x60test\x60 \x60npm run test:unit && npm run test:e2e\x60 \x60test:unit\x60 \x60node --test tests/core.test.js tests/ui.test.js\x60 \x60test:e2e\x60 \x60npx playwright test tests/ui.spec.js\x60';
  const read = (body: string) =>
    initialVerification(
      md,
      ['package.json', 'app.js', 'tests/core.test.js'],
      body,
      verify,
    );
  assert.deepEqual(read(card), {
    command: verify,
    http: false,
    scripts: {
      start: 'node app.js',
      dev: 'node app.js',
      build: 'node build.js',
      test: 'npm run test:unit && npm run test:e2e',
      'test:unit': 'node --test tests/core.test.js tests/ui.test.js',
      'test:e2e': 'npx playwright test tests/ui.spec.js',
    },
  });
  assert.equal(read(card.replace(' tests/ui.test.js', '')), undefined);
  const tasks = (body: string) => md.replace('\n', '\n  - ' + body + '\n');
  const invalid = tasks(card.replace(' tests/ui.test.js', ''));
  const issues = bootstrapTaskIssues(
    invalid,
    parseTasksMarkdown(invalid).tasks,
    true,
  ).join('\n');
  assert.match(
    issues,
    /test:unit[^\n]*node --test tests\/core\.test\.js tests\/ui\.test\.js/,
  );
  assert.doesNotMatch(issues, /Quote the exact scripts\.start/);
  const declared = JSON.stringify(read(card)!.scripts);
  const approved = (content: string) => [
    {file: 'docs/changes/save/specs/core/spec.md', content},
  ];
  const browser = 'npx playwright test tests/ui.spec.js';
  const minimal =
    '`scripts.start`=`node app.js`、`scripts.test`=`' + verify + '`';
  const direct = minimal + '、`test:e2e`=`' + browser + '`';
  const scripts = '唯一 `package.json` 脚本清单为 ' + direct + '。';
  const compare = (body: string, contract = scripts) =>
    bootstrapTaskIssues(
      tasks(body),
      parseTasksMarkdown(tasks(body)).tasks,
      true,
      approved(contract),
    );
  assert.match(compare(minimal).join('\n'), /STALE_CONTRACT.*test:e2e/);
  assert.deepEqual(compare(minimal, '可选示例 ' + scripts), []);
  assert.deepEqual(compare(direct), []);
  assert.deepEqual(
    compare(direct.replace('`test:e2e`', '`scripts.test:e2e`')),
    [],
  );
  assert.match(
    compare(direct.replace('/ui.spec.', '/unknown.spec.')).join('\n'),
    /test:e2e/,
  );
  const bound = (body: string, qa = verify + '\n' + browser) =>
    initialVerification(
      tasks(body),
      ['package.json', 'app.js', 'tests/core.test.js'],
      body,
      qa,
    );
  assert.deepEqual(bound(direct), {
    command: verify,
    http: false,
    scripts: {start: 'node app.js', test: verify, 'test:e2e': browser},
  });
  assert.equal(bound(direct, verify), undefined);
  assert.equal(bound(direct, verify + '\n' + browser + '.disabled'), undefined);
  assert.equal(
    initialVerification(
      tasks(minimal),
      ['package.json', 'app.js', 'tests/core.test.js'],
      direct,
      verify + '\n' + browser,
    ),
    undefined,
  );
  assert.equal(
    bound(direct.replace(browser, browser + ' && extra')),
    undefined,
  );
  assert.equal(bound(direct.replace('/ui.spec.', '/unknown.spec.')), undefined);
  assert.equal(bound(direct + ' `test:e2e`=`node app.js`'), undefined);
  const aggregate = 'npm run test:unit && npm run test:e2e';
  const unit = 'node --test tests/core.test.js tests/ui.test.js';
  const full = {
    start: 'node app.js',
    test: aggregate,
    'test:unit': unit,
    'test:e2e': browser,
  };
  const qualified = Object.entries(full)
    .map(([name, cmd]) => '`scripts.' + name + '` = `' + cmd + '`')
    .join('、');
  const list = '- ' + qualified.replaceAll('、', '\r\n- ');
  const shortList = list.replace(' tests/ui.test.js', '');
  for (const lead of [
    '初始模块建立唯一 `package.json`，后续任务不得改写脚本。唯一脚本契约如下：',
    '### 唯一脚本契约\n\n初始 T1 建立唯一 `package.json`；后续任务 MUST NOT 改写脚本。命令如下：',
    'The required package.json scripts are:',
  ]) {
    assert.match(
      compare(qualified, lead + '\n\n' + shortList).join('\n'),
      /STALE_CONTRACT.*test:unit/,
    );
    assert.deepEqual(compare(qualified, lead + '\n\n' + list), []);
  }
  for (const lead of [
    '可选示例：',
    '旧版唯一脚本契约：',
    'Required scripts example:',
    '唯一脚本契约：\n\n### 示例',
    '唯一脚本契约：\n\n可选方案',
  ]) {
    assert.deepEqual(compare(qualified, lead + '\n' + shortList), []);
  }
  const inline =
    '首次且唯一创建 manifest，脚本一次性声明：' +
    Object.entries(full)
      .map(([name, cmd]) => '`"' + name + '": "' + cmd + '"`')
      .join('；') +
    '。后续任务不得重写脚本。';
  assert.deepEqual(compare(qualified, inline), []);
  const omitted = tasks('Run checks directly.').replace('package.json,', '');
  const withoutManifest = (content: string) =>
    bootstrapTaskIssues(
      omitted,
      parseTasksMarkdown(omitted).tasks,
      true,
      approved(content),
    );
  assert.match(
    withoutManifest(inline).join('\n'),
    /STALE_CONTRACT.*package\.json/,
  );
  assert.deepEqual(withoutManifest('Optional example: ' + inline), []);
  assert.match(withoutManifest(scripts).join('\n'), /STALE_CONTRACT.*test:e2e/);
  assert.match(
    compare(qualified, inline.replace('node app.js', 'node alt.mjs')).join(
      '\n',
    ),
    /STALE_CONTRACT.*start/,
  );
  assert.deepEqual(bound(qualified), {
    command: verify,
    http: false,
    scripts: full,
  });
  assert.match(
    compare(minimal, inline).join('\n'),
    /STALE_CONTRACT.*full test/,
  );
  assert.match(
    compare(qualified, inline.replace(' tests/ui.test.js', '')).join('\n'),
    /STALE_CONTRACT.*test:unit/,
  );
  assert.deepEqual(compare(minimal, '可选示例 ' + inline), []);
  assert.match(
    compare(qualified + '、`scripts.smoke`=`node app.js`', inline).join('\n'),
    /unsupported script aliases.*smoke/,
  );
  for (const invalid of [
    qualified.replace(unit, 'node --test tests/ui.test.js tests/core.test.js'),
    qualified + '、`test:unit`=`' + unit + ' && extra`',
    qualified + '、`scripts.test`=`' + verify + '`',
    qualified +
      '、`scripts.test`=`' +
      verify +
      '`. Do not edit the manifest later.',
    qualified.replace(
      '`scripts.test:unit`',
      '`scripts.test:unit`=`node --test tests/other.test.js`、`scripts.test:unit`',
    ),
    qualified.replace(browser, browser + ' && extra') +
      ' 参考 `' +
      browser +
      '`',
  ]) {
    assert.match(compare(invalid, inline).join('\n'), /Aggregate npm test/);
    assert.equal(bound(invalid), undefined);
  }
  const spec =
    'The final scripts must match exactly.\n\n\x60\x60\x60json\n' +
    declared +
    '\n\x60\x60\x60';
  const published = tasks(card);
  const reassigned = tasks(
    'After integration update `package.json` scripts. ' + card,
  );
  assert.match(
    bootstrapTaskIssues(
      reassigned,
      parseTasksMarkdown(reassigned).tasks,
      true,
    ).join('\n'),
    /SCRIPT_OWNER_CONFLICT/,
  );
  const restricted = tasks(
    'Do not update package.json after integration. ' + card,
  );
  assert.deepEqual(
    bootstrapTaskIssues(restricted, parseTasksMarkdown(restricted).tasks, true),
    [],
  );
  const check = (content: string) =>
    bootstrapTaskIssues(
      published,
      parseTasksMarkdown(published).tasks,
      true,
      approved(content),
    );
  assert.deepEqual(check(spec), []);
  const manifest = (
    lead: string,
    scripts: Record<string, string>,
    nested = false,
  ) =>
    [
      lead,
      '',
      '```json',
      JSON.stringify(nested ? {type: 'module', scripts} : scripts),
      '```',
      '',
    ].join('\r\n');
  const directManifest = manifest('首项建立的脚本固定为：', {
    ...full,
    test: verify,
  });
  const final = manifest(
    '初始 manifest 即声明。完整准确 manifest 脚本如下：',
    full,
    true,
  );
  const workflow = {
    changeId: 'save',
    reviewRounds: [],
    critiqueFindings: [],
    userInput: {versions: []},
    triage: {requiresHumanSignOff: true},
    grounding: {
      probes: {
        testsAndVcs: {isGitRepo: true, otherFileCount: 0},
        structure: {sourceRoots: [], configFiles: []},
      },
    },
  } as unknown as NonNullable<Parameters<typeof checkDraftDocument>[3]>;
  const checkManifest = (content: string) =>
    checkDraftDocument(
      'docs/changes/save/design.md',
      '---\nid: design\nproject: save\ndescription: Script plan\ntype: design\nversion: 1.0.0\nstatus: draft\ndepends_on: []\nupdated_at: 2026-12-29\n---\n# Plan\n' +
        content,
      undefined,
      workflow,
    );
  const broken = '第一项建立的脚本固定为：\n\n```json\n' + final;
  const separateConfig =
    '集成任务必须创建 `playwright.config.mjs`，并使用现有浏览器。';
  assert.match(
    checkManifest(separateConfig).join('\n'),
    /SCRIPT_OWNER_CONFLICT.*playwright\.config\.mjs/,
  );
  assert.deepEqual(
    checkManifest('无需创建 `playwright.config.mjs`，由测试套件配置浏览器。'),
    [],
  );
  assert.deepEqual(checkManifest('Playwright 配置由集成任务负责。'), []);
  assert.match(
    checkManifest(broken).join('\n'),
    /SCRIPT_OWNER_CONFLICT.*JSON.*14\b/,
  );
  assert.deepEqual(check(broken), []);
  assert.deepEqual(checkManifest('可选示例：' + broken), []);
  assert.deepEqual(checkManifest('~~~~markdown\n' + broken + '\n~~~~'), []);
  for (const field of ['test:unit', 'test:e2e'] as const) {
    const invalid = manifest('Exact scripts', {...full, [field]: ''});
    assert.match(
      checkManifest(invalid).join('\n'),
      new RegExp('SCRIPT_OWNER_CONFLICT.*' + field),
    );
    assert.deepEqual(checkManifest('Optional example: ' + invalid), []);
  }
  const dual = [
    {file: 'docs/changes/save/design.md', content: final},
    ...approved(
      manifest('Exact scripts', {...full, start: 'node alternate.mjs'}),
    ),
  ];
  assert.match(
    staleContracts(workflow, dual)
      .map(c => c.issue)
      .join('\n'),
    /STALE_CONTRACT.*start.*alternate\.mjs/,
  );
  assert.deepEqual(
    staleContracts(workflow, [dual[0]!, ...approved(final)]),
    [],
  );
  const scriptLead =
    '唯一 `package.json` 由首个模块创建并一次声明完整脚本。完整契约为：';
  const design = manifest(
    '唯一 `package.json` 在项目开始时声明完整脚本：',
    {
      ...full,
      test: 'npm run test:unit && ' + browser,
    },
    true,
  );
  const shortened = manifest(scriptLead, {...full, 'test:unit': verify}, true);
  const compareUpstream = (content: string) =>
    staleContracts(workflow, [
      {...dual[0]!, content},
      ...approved(shortened),
    ]).map(c => c.issue);
  assert.match(
    compareUpstream(design).join('\n'),
    /STALE_CONTRACT.*test:unit.*tests\/ui.test.js/,
  );
  assert.deepEqual(compareUpstream('旧版示例：' + design), []);
  assert.match(
    check(shortened).join('\n'),
    /STALE_CONTRACT.*test:unit.*tests\/ui.test.js/,
  );
  assert.deepEqual(check(manifest(scriptLead, full, true)), []);
  assert.deepEqual(
    staleContracts(workflow, [
      dual[0]!,
      ...approved('Optional example: ' + dual[1]!.content),
    ]),
    [],
  );
  assert.match(
    checkManifest('Exact scripts\n~~~json\n{}').join('\n'),
    /SCRIPT_OWNER_CONFLICT.*JSON/,
  );
  assert.match(
    checkManifest('Exact scripts\n~~~json\n{,}\n~~~').join('\n'),
    /SCRIPT_OWNER_CONFLICT.*JSON/,
  );
  const firstCheck =
    '首项首次验证仅直接执行 `node --test tests/entry.test.js`，不运行聚合。\n';
  const snapshot = [
    {file: 'docs/changes/save/design.md', content: firstCheck + final},
    ...approved(broken),
  ];
  assert.deepEqual(
    staleContracts(workflow, snapshot).map(c => c.file),
    ['docs/changes/save/design.md', 'docs/changes/save/specs/core/spec.md'],
  );
  assert.deepEqual(
    staleContracts(
      {
        ...workflow,
        freezeManifest: {} as NonNullable<typeof workflow.freezeManifest>,
      },
      snapshot,
    ),
    [],
  );
  assert.match(
    checkManifest(firstCheck + final).join('\n'),
    /SCRIPT_OWNER_CONFLICT.*test:unit.*tests\/entry\.test\.js/,
  );
  assert.deepEqual(
    checkManifest(firstCheck.replace('entry', 'core') + final),
    [],
  );
  assert.deepEqual(checkManifest('旧版示例：' + firstCheck + final), []);
  assert.deepEqual(
    checkManifest('首项不得运行 `node --test tests/later.test.js`。\n' + final),
    [],
  );
  assert.deepEqual(checkManifest('```md\n' + firstCheck + '```\n' + final), []);
  assert.deepEqual(
    checkManifest(firstCheck + manifest('脚本固定为：', {test: verify})),
    [],
  );
  assert.match(
    check(directManifest + final).join('\n'),
    /SCRIPT_OWNER_CONFLICT.*test.*node --test tests\/core\.test\.js/,
  );
  assert.deepEqual(check('旧版示例：' + directManifest + final), []);
  assert.deepEqual(check(final + final), []);
  assert.match(
    withoutManifest(
      manifest(
        '唯一 manifest owner，后续任务不改写脚本。准确脚本为：',
        full,
        true,
      ),
    ).join('\n'),
    /STALE_CONTRACT.*package\.json/,
  );
  assert.match(
    check(
      manifest('准确脚本为：', {
        ...full,
        'test:unit': 'node --test tests/other.test.js',
      }) + final,
    ).join('\n'),
    /SCRIPT_OWNER_CONFLICT.*test:unit/,
  );
  assert.deepEqual(
    check(
      '可选示例：' +
        manifest('准确脚本为：', {
          ...full,
          'test:unit': 'node --test tests/other.test.js',
        }) +
        final,
    ),
    [],
  );
  const withDev = {...full, dev: full.start};
  const pinned =
    '初始任务创建唯一 `package.json`，后续任务不得改写脚本或另建清单：\n\n' +
    '```json\n' +
    JSON.stringify({scripts: withDev}) +
    '\n```';
  const paired = (design: string, spec: string, plan = tasks(qualified)) =>
    bootstrapTaskIssues(plan, parseTasksMarkdown(plan).tasks, true, [
      {file: 'docs/changes/save/design.md', content: design},
      ...approved(spec),
    ]);
  const sources = '源码计划：`app.js`、`src/base.css`、`src/codec.mjs`。';
  const files =
    '源文件计划：`src/codec.mjs`、`src/base.css`、`app.js`。测试路径固定为 `tests/core.test.js`。';
  assert.match(
    paired(sources, files).join('\n'),
    /UNASSIGNED_SOURCE.*src\/base\.css.*src\/codec\.mjs/,
  );
  assert.deepEqual(
    paired(
      sources,
      files,
      tasks(qualified).replace(
        'scope:ui.js,',
        'scope:ui.js,src/base.css,src/codec.mjs,',
      ),
    ),
    [],
  );
  assert.deepEqual(paired('可选示例 ' + sources, files), []);
  assert.deepEqual(paired(sources, '源文件计划：`app.js`。'), []);
  assert.deepEqual(paired(sources, '```md\n' + files + '\n```'), []);
  assert.match(withoutManifest(pinned).join('\n'), /STALE_CONTRACT.*package/);
  assert.match(compare(qualified, pinned).join('\n'), /STALE_CONTRACT.*dev/);
  const complete = qualified + '、`scripts.dev` = `node app.js`';
  assert.deepEqual(compare(complete, pinned), []);
  assert.deepEqual(bound(complete)?.scripts, withDev);
  assert.equal(
    bound(complete.replace('dev` = `node app', 'dev` = `node ui')),
    undefined,
  );
  assert.deepEqual(withoutManifest('可选示例 ' + pinned), []);
  const row = {
    key: 'core',
    deps: [],
    title: 'Core',
    scope: ['app.js', 'tests/core.test.js'],
    req: ['REQ-01'],
    steps: ['Implement the state machine and assertions'],
    limits: 'Preserve verification',
    verify,
    expected: 'All state transitions match',
  };
  const compile = (source: string) =>
    renderTaskPlan(
      {stages: [{name: 'Core', gate: 'checks', tasks: [row]}]},
      {
        changeId: 'save',
        project: 'save',
        dependencies: ['specs/core/spec.md@1.0.0'],
        formal: true,
        needsBootstrap: true,
        specifications: approved(source),
      },
    );
  assert.match(compile('Optional example: ' + pinned), /Core/);
  assert.throws(() => compile(pinned), /STALE_CONTRACT.*package\.json/);
  const unsupported = JSON.stringify({scripts: {...full, 'test:core': verify}});
  for (const lead of [
    '脚本在首卡 package.json 一次性定义，后续不改写脚本：',
    '唯一 manifest 定义以下全部脚本，路径精确列出。',
    'The final scripts must match exactly.',
  ]) {
    const upstream = [lead, '', '```json', unsupported, '```'].join('\n');
    assert.match(
      check(upstream).join('\n'),
      /SCRIPT_OWNER_CONFLICT.*test:core.*node --test tests\/core\.test\.js/,
    );
    assert.deepEqual(check('可选示例：' + upstream), []);
    assert.deepEqual(
      check(upstream.replace(unsupported, JSON.stringify({scripts: full}))),
      [],
    );
  }
  const quotedUnit = 'node --test "tests/core.test.js" "tests/ui.test.js"';
  const extraBrowser = browser + ' && npx playwright test tests/touch.spec.js';
  for (const [name, lead] of [
    ['design.md', '首卡创建唯一的 `package.json`。脚本值按以下内容固定：'],
    [
      'specs/core/spec.md',
      '新建一个 `package.json`，由首模块拥有，后续不得重写 manifest 或修改脚本。命令和所属测试文件如下：',
    ],
  ] as const) {
    const fromManifest = (cmd: string, prefix = '') =>
      bootstrapTaskIssues(
        published,
        parseTasksMarkdown(published).tasks,
        true,
        [
          {
            file: 'docs/changes/save/' + name,
            content: [
              prefix + lead,
              '',
              '```json',
              JSON.stringify({
                scripts: {...full, 'test:unit': quotedUnit, 'test:e2e': cmd},
              }),
              '```',
            ].join('\r\n'),
          },
        ],
      );
    assert.match(
      fromManifest(extraBrowser).join('\n'),
      /STALE_CONTRACT.*test:e2e.*tests\/touch\.spec\.js/,
    );
    assert.deepEqual(fromManifest(browser), []);
    assert.deepEqual(fromManifest(extraBrowser, '可选示例：'), []);
  }
  assert.deepEqual(nodeTestFiles(quotedUnit), []);
  const first =
    '初始 \x60scripts.test\x60 必须为首个 verify 命令 \x60node --test tests/core.test.js\x60。';
  const staged = tasks(
    '集成后由下游任务将 \x60scripts.test\x60 更新为完整聚合入口。' + card,
  );
  assert.match(
    bootstrapTaskIssues(staged, parseTasksMarkdown(staged).tasks, true).join(
      '\n',
    ),
    /SCRIPT_OWNER_CONFLICT/,
  );
  assert.match(check(first + '\n' + spec).join('\n'), /SCRIPT_OWNER_CONFLICT/);
  assert.deepEqual(
    check(first.replace('必须为', '不应设为') + '\n' + spec),
    [],
  );
  const conflict = spec.replace(' tests/ui.test.js', '');
  assert.match(
    check(conflict).join('\n'),
    /STALE_CONTRACT.*test:unit.*tests\/ui.test.js/,
  );
  assert.deepEqual(
    check(conflict.replace('must match exactly', 'example')),
    [],
  );
  assert.deepEqual(check(conflict.replace('{', '{,')), []);
  assert.deepEqual(
    check(
      conflict.replace('tests/core.test.js', 'tests/core.test.js && extra'),
    ),
    [],
  );
  assert.equal(
    read(card.replace('node build.js', 'node build.js && whoami')),
    undefined,
  );
});
