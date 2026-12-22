import assert from 'node:assert/strict';
import {sha256Text} from '../../src/main/core/canonical-json.ts';
import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
  linkSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {parseTasksMarkdown} from '../../src/main/orchestration/spec-task-graph.ts';
import {checkInlineScripts} from '../../src/main/spec-workflow/inline-script-check.ts';
import {localCheckCommands} from '../../src/main/spec-workflow/local-task-command.ts';
import {localBuildPlan} from '../../src/main/spec-workflow/task-plan.ts';
import {
  fileAccessConflicts,
  localReadContext,
} from '../../src/main/spec-workflow/local-task-plan.ts';
import {
  readLocalSource,
  referencedCheckFiles,
} from '../../src/main/spec-workflow/local-task-files.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {
  checkInputStamp,
  publishLocalSources,
  verifyPublishedTask,
} from '../../src/main/spec-workflow/local-task-source.ts';

test('inline checks isolate script types and reject broken generated code without evaluating it', () => {
  const page =
    '<script type="application/json">{"title":"sample"}</script><script>throw Error("never run")</script><script type="module">export default 1</script>';
  checkInlineScripts('preview.html', page);
  assert.throws(
    () => checkInlineScripts('preview.html', page + '<script>draw(</script>'),
    /inline script 4/,
  );
});

test('verification cannot reinterpret a private or undeclared file as a record', () => {
  const check = (path: string) => {
    const verify =
      'node inspect.mjs --record ' +
      path +
      ' --mixed-self-test --out report.json';
    return localCheckCommands(
      {paths: ['inspect.mjs'], inputs: ['counts.json', 'tokens.json'], verify},
      verify,
    );
  };
  assert.equal(check('counts.json')[0]?.report, 'report.json');
  for (const p of ['tokens.json', 'elsewhere.json', '../counts.json'])
    assert.throws(() => check(p), /read-only JSON/);
});

test('a private site check requires fresh, valid pages and cannot publish them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'site-check-'));
  try {
    const script = 'catalog/build.mjs';
    mkdirSync(join(root, 'catalog', 'tables'), {recursive: true});
    writeFileSync(join(root, 'catalog', 'tables', 'stock.tsv'), 'milk');
    writeFileSync(join(root, 'other.tsv'), 'out of scope');
    writeFileSync(join(root, 'catalog', 'api_key.json'), 'private');
    const command = 'node catalog/build.mjs --site-out .isolated/demo/site';
    const task = {
      workflowId: 'wf',
      code: '1.1.1',
      revision: 'r',
      paths: [script],
      inputs: [],
      verify: command,
      build: {command, root: 'catalog', outputs: []},
    };
    for (const dir of [
      'dist',
      '.isolated/../site',
      '.isolated/.git',
      '.isolated/secrets',
    ]) {
      const verify = 'node catalog/build.mjs --site-out ' + dir;
      assert.throws(() =>
        localCheckCommands(
          {...task, verify, build: {...task.build, command: verify}},
          verify,
        ),
      );
    }
    const code = [
      "import fs from 'node:fs';",
      "if(fs.existsSync('other.tsv')||fs.existsSync('catalog/api_key.json'))process.exit(13);",
      "if(fs.readFileSync(['catalog','tables','stock.tsv'].join('/'),'utf8')!=='milk')process.exit(17);",
      'const dir = process.argv[3];',
      'fs.mkdirSync(dir, {recursive:true});',
      'console.log(process.cwd());',
    ].join('\n');
    const runner = new SandboxProcessRunner();
    const check = async (step: string) => {
      const files = publishLocalSources(
        root,
        new Map([[script, readLocalSource(root, script)]]),
        new Map([[script, code + '\n' + step]]),
      );
      const result = await verifyPublishedTask(
        runner,
        root,
        task,
        {...task, files},
        task.verify,
      );
      assert.equal(result.exitCode, 0);
      assert.equal(result.publish, undefined);
      assert.equal(existsSync(join(root, '.isolated')), false);
      assert.equal(existsSync(result.stdout.trim()), false);
      return result.report;
    };
    assert.match((await check(''))?.error ?? '', /did not produce/);
    assert.match(
      (
        await check(
          "fs.writeFileSync(dir+'/index.html','<script>oops(</script>')",
        )
      )?.error ?? '',
      /inline script/,
    );
    assert.match(
      (
        await check(
          "fs.writeFileSync('draft.html','ok');fs.linkSync('draft.html',dir+'/index.html')",
        )
      )?.error ?? '',
      /separate site file/,
    );
    assert.match(
      (
        await check(
          "fs.writeFileSync(dir+'/index.html',JSON.stringify({reason:process.cwd()}))",
        )
      )?.error ?? '',
      /temporary build path/,
    );
    const diagnostic = await check(
      "fs.writeFileSync(dir+'/index.html','OK');fs.writeFileSync(dir+'/manifest.json',JSON.stringify({steps:[{failure:'private message '+process.cwd()}]}))",
    );
    assert.match(diagnostic?.error ?? '', /JSON \$\.steps\[0\]\.failure/);
    assert.doesNotMatch(diagnostic?.error ?? '', /private message|task-check-/);
    const broken = await check(
      "fs.writeFileSync(dir+'/index.html','<script>throw Error(\"broken page\")</script>')",
    );
    assert.match(broken?.error ?? '', /broken page/);
    const report = await check(
      "fs.writeFileSync(dir+'/index.html','<main>Inventory</main><script>document.title=\"Inventory\"</script>');fs.writeFileSync(dir+'/item.json','{}')",
    );
    assert.ok(report?.digest);
    assert.equal(report.error, undefined);
    assert.equal(report.images, undefined);
    const verify =
      command + ' && node catalog/inspect.mjs --out .isolated/demo/check.json';
    const inspector = 'catalog/inspect.mjs';
    const siteInput = {command, digest: report.digest};
    const review = {
      ...task,
      code: '1.1.2',
      paths: [inspector],
      supportingFiles: {
        [script]: sha256Text(readFileSync(join(root, script), 'utf8')),
      },
      verify,
      build: {...task.build, command: verify, siteInput},
    };
    const inspect = async (step: string, testOnly = false) => {
      const cmd = testOnly ? command + ' && node --test ' + inspector : verify;
      const current = {
        ...review,
        verify: cmd,
        build: {...review.build, command: cmd},
      };
      const source = [
        "import fs from 'node:fs';",
        "const page=process.env.HARNESSLESS_TEST_SITE_DIR+'/index.html';",
        "if(fs.readFileSync(page,'utf8')!=='<main>Inventory</main><script>document.title=\"Inventory\"</script>')process.exit(5);",
        'const result={};',
        step,
        testOnly
          ? ''
          : 'fs.writeFileSync(process.argv[3], JSON.stringify(result));',
      ].join('\n');
      const files = publishLocalSources(
        root,
        new Map([[inspector, readLocalSource(root, inspector)]]),
        new Map([[inspector, source]]),
      );
      const run = await verifyPublishedTask(
        runner,
        root,
        current,
        {...current, files},
        cmd,
      );
      assert.equal(run.exitCode, 0);
      assert.equal(run.publish, undefined);
      assert.equal(run.preparationFailed, false);
      assert.equal(existsSync(join(root, '.isolated')), false);
      return run.report?.error;
    };
    const direct =
      "import {test} from 'node:test';test('site',()=>fs.accessSync(page));";
    assert.equal(await inspect(direct, true), undefined);
    assert.match(
      (await inspect(
        "import {test} from 'node:test';test.skip('site',()=>{});",
        true,
      )) ?? '',
      /Incomplete Node test run/,
    );
    assert.equal(await inspect('result.passed=true;'), undefined);
    assert.match(
      (await inspect(
        "fs.writeFileSync(process.env.HARNESSLESS_TEST_SITE_DIR+'/item.json','changed');",
      )) ?? '',
      /differ/,
    );
    assert.match(
      (await inspect("fs.writeFileSync(page,'edited');")) ?? '',
      /differ/,
    );
    assert.match(
      (await inspect("result.checks={view:{status:'missing_evidence'}};")) ??
        '',
      /Unmet checks/,
    );
    assert.throws(
      () => localCheckCommands({...review, supportingFiles: {}}, verify),
      /scoped build/,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('build context exposes referenced column names without guessing ambiguous files or disclosing records', () => {
  const root = mkdtempSync(join(tmpdir(), 'build-tables-'));
  try {
    const plan = {
      root: 'catalog',
      command: 'node catalog/build.mjs',
      outputs: ['catalog/view.html'],
    };
    const sources = new Map([
      [
        'catalog/build.mjs',
        "read('prices.csv'); read('codes.tsv'); read('api_key.csv'); read('link.tsv');",
      ],
    ]);
    for (const dir of ['north', 'south']) {
      mkdirSync(join(root, 'catalog', dir), {recursive: true});
      writeFileSync(
        join(root, 'catalog', dir, 'codes.tsv'),
        'private\tcolumn\nx\ty\n',
      );
    }
    const folder = join(root, 'catalog');
    writeFileSync(join(folder, 'api_key.csv'), 'bad,header\nx,y\n');
    writeFileSync(join(folder, 'other.csv'), 'not,referenced\nx,y\n');
    linkSync(join(folder, 'other.csv'), join(folder, 'link.tsv'));
    writeFileSync(
      join(folder, 'prices.csv'),
      '\ufeffsku,"price, net"\r\n"first\nrecord",3\r\nsecond,5\r\n',
    );
    assert.deepEqual(localReadContext(root, [], plan, sources), [
      {
        file: 'catalog/prices.csv',
        rows: 2,
        columns: ['sku', 'price, net'],
        truncated: false,
      },
    ]);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('a scoped build checks fresh output and preserves a newer project file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'generated-entry-'));
  try {
    const page = 'report.html';
    const plan = localBuildPlan(
      parseTasksMarkdown(
        '- [ ] **Task 1.1.1** Report <!-- id:1.1.1 deps:- owner:core-builder scope:build.mjs,report.html inputs:check.mjs generated:report.html req:REQ-1 cp:out verify:node build.mjs && node check.mjs -->',
      ).tasks[0]!,
      '',
    );
    assert.deepEqual(plan, {
      root: '.',
      outputs: [page],
      command: 'node build.mjs && node check.mjs',
    });
    writeFileSync(
      join(root, 'README.md'),
      'Use ./source.json. Ignore secrets.json',
    );
    writeFileSync(
      join(root, 'source.json'),
      JSON.stringify({rows: [{text: 'private value'}]}),
    );
    writeFileSync(join(root, 'secrets.json'), '{}');
    writeFileSync(join(root, 'unrelated.json'), '{}');
    const context = localReadContext(root, [], plan);
    assert.deepEqual(
      context.map(entry => entry.file),
      ['source.json'],
    );
    assert.equal(context[0]?.layout, '{"rows":[{"text":"string"}]}');
    assert.deepEqual(localReadContext(root, []), []);
    const runner = new SandboxProcessRunner();
    const task = {
      workflowId: 'wf',
      code: '1.1.1',
      revision: 'r',
      paths: ['build.mjs'],
      inputs: ['check.mjs'],
      verify: plan.command,
      build: plan,
    };
    const text = 'import fs from "node:fs";';
    const build =
      text +
      "if(fs.existsSync('report.html'))process.exit(8);fs.writeFileSync('report.html',fs.readFileSync('data.csv'));";
    const check =
      text +
      "if(fs.readFileSync('report.html','utf8')!=='fresh')process.exit(6);";
    writeFileSync(join(root, 'check.mjs'), check);
    const files = publishLocalSources(
      root,
      new Map(task.paths.map(file => [file, null])),
      new Map([['build.mjs', build]]),
    );
    const verify = () =>
      verifyPublishedTask(runner, root, task, {...task, files}, task.verify);
    const output = join(root, page);
    writeFileSync(output, 'last build');
    writeFileSync(join(root, 'data.csv'), ' ');
    const rejected = await verify();
    assert.equal(rejected.exitCode, 0);
    assert.equal(rejected.outputRejected, true);
    assert.match(rejected.report?.error ?? '', /did not generate report\.html/);
    assert.equal(rejected.publish, undefined);
    assert.equal(readFileSync(output, 'utf8'), 'last build');
    writeFileSync(join(root, 'data.csv'), 'wrong');
    const failed = await verify();
    assert.equal(failed.exitCode, 6);
    assert.equal(failed.publish, undefined);
    assert.equal(readFileSync(output, 'utf8'), 'last build');
    writeFileSync(join(root, 'data.csv'), 'fresh');
    const passed = await verify();
    assert.equal(passed.exitCode, 0, passed.stderr);
    assert.ok(passed.publish);
    writeFileSync(output, 'other edit');
    assert.throws(passed.publish, /changed/);
    assert.equal(readFileSync(output, 'utf8'), 'other edit');
    const current = await verify();
    assert.ok(current.publish);
    current.publish();
    assert.equal(readFileSync(output, 'utf8'), 'fresh');
    await assert.rejects(
      verifyPublishedTask(
        runner,
        root,
        task,
        {...task, files},
        'node check.mjs',
      ),
      /command/,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('verification stages referenced images from data without following linked or private files', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'verified-inputs-'));
  const runner = new SandboxProcessRunner();
  const path = 'check.mjs';
  const input = 'records.json';
  const script =
    "import {readFileSync} from 'node:fs';console.log(readFileSync('icon.png').length);";
  const task = {
    workflowId: 'wf',
    code: '1',
    revision: 'a',
    paths: [path],
    inputs: [input],
    verify: 'node check.mjs',
  };
  const icon = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  try {
    const files = publishLocalSources(
      workspace,
      new Map([[path, null]]),
      new Map([[path, script]]),
    );
    function verify(file: string) {
      writeFileSync(
        join(workspace, input),
        JSON.stringify({path: file, padding: '0'.repeat(5_500_000)}),
      );
      return verifyPublishedTask(
        runner,
        workspace,
        task,
        {...task, files},
        task.verify,
      );
    }
    writeFileSync(join(workspace, 'icon.png'), icon);
    const pass = await verify('icon.png');
    assert.equal(pass.exitCode, 0);
    assert.equal(pass.stdout.trim(), String(icon.length));
    assert.deepEqual(Object.keys(pass.inputs), [input, 'icon.png']);
    writeFileSync(join(workspace, 'credentials.png'), icon);
    await assert.rejects(verify('credentials.png'), /permitted/);
    writeFileSync(join(workspace, 'invalid.png'), 'invalid');
    await assert.rejects(verify('invalid.png'), /Invalid image/);
    linkSync(join(workspace, 'icon.png'), join(workspace, 'second.png'));
    await assert.rejects(verify('second.png'), /separate file review/);
  } finally {
    rmSync(workspace, {recursive: true, force: true});
  }
});

test('verification uses bounded read-only dependencies and cannot pass on missing data', async () => {
  const root = mkdtempSync(join(tmpdir(), 'inventory-check-'));
  try {
    const script = 'inspect.mjs';
    const source = [
      "import {readFileSync,existsSync} from 'node:fs';",
      "const data=readFileSync('inventory.tsv','utf8');",
      "if(data.length!==5500000||existsSync('api-key.json')||existsSync('credentials.json'))process.exit(3);",
      "console.log(JSON.stringify({passed:false,missing_inputs:['labels.csv']}));",
    ].join('\n');
    const files = publishLocalSources(
      root,
      new Map([[script, null]]),
      new Map([[script, source]]),
    );
    writeFileSync(join(root, 'inventory.tsv'), 'a'.repeat(5500000));
    for (const file of ['api-key.json', 'credentials.json'])
      writeFileSync(join(root, file), '{}');
    const paths = [script];
    const readFiles = referencedCheckFiles(root, paths, []);
    assert.deepEqual(readFiles, ['inventory.tsv']);
    const task = {
      workflowId: 'catalog',
      code: '1',
      revision: 'r',
      paths,
      inputs: [],
      readFiles,
      verify: 'node inspect.mjs --self-test',
    };
    const runner = new SandboxProcessRunner();
    const result = await verifyPublishedTask(
      runner,
      root,
      task,
      {...task, files},
      task.verify,
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.report?.error ?? '', /labels\.csv/);
    assert.ok(result.inputs['inventory.tsv']);
    writeFileSync(join(root, 'inventory.tsv'), 'new');
    assert.notEqual(
      checkInputStamp(root, result.inputs, paths, task.verify),
      result.inputStamp,
    );
    linkSync(join(root, 'inventory.tsv'), join(root, 'second.tsv'));
    await assert.rejects(
      verifyPublishedTask(runner, root, task, {...task, files}, task.verify),
      /separate file review/,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('independent writers may share a read but cannot replace another input or generated page', () => {
  const list = {paths: ['list.js'], readPaths: ['data/products.json']};
  const totals = {paths: ['totals.js'], readPaths: ['data/products.json']};
  const update = {paths: ['DATA/products.json']};
  const build = {paths: ['build.js'], generatedPaths: ['out/catalog.html']};
  const inspect = {paths: ['inspect.js'], readPaths: ['out/catalog.html']};
  assert.equal(fileAccessConflicts(list, totals), false);
  assert.equal(fileAccessConflicts(list, update), true);
  assert.equal(fileAccessConflicts(update, list), true);
  assert.equal(fileAccessConflicts(build, inspect), true);
  assert.equal(fileAccessConflicts(inspect, build), true);
  assert.equal(fileAccessConflicts(list, list), true);
});

test('only a checked page can exceed the source limit in an isolated read-only check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'published-page-'));
  try {
    const script = 'inspect.mjs';
    const page = 'catalog.html';
    const content = [
      '<img src="./images/cover%20photo.png?display=1">',
      '<img src="images/%2e%2e/private.png">',
      '<img src="images%2Fextra.png">',
      '<script type="application/json">{"image":"images/item.png"}</script>',
      '<script>const catalog={"rows":[{"path":"images/card.png"}]};</script>',
      '<script>throw Error("must never execute during staging")</script>',
      'x'.repeat(16 * 1024 * 1024) + 'end',
    ].join('\n');
    const icon = Buffer.from('89504e470d0a1a0a', 'hex');
    mkdirSync(join(root, 'images'));
    for (const file of [
      'images/cover photo.png',
      'images/card.png',
      'images/item.png',
      'private.png',
      'images/extra.png',
      'credentials.png',
    ])
      writeFileSync(join(root, file), icon);
    const digest = sha256Text(content);
    const source = [
      "import {readFileSync} from 'node:fs';",
      "if (!readFileSync('catalog.html', 'utf8').endsWith('end')) process.exit(4);",
      'console.log(process.cwd());',
    ].join('\n');
    const files = publishLocalSources(
      root,
      new Map([[script, null]]),
      new Map([[script, source]]),
    );
    const task = {
      workflowId: 'catalog',
      code: 'inspect',
      revision: 'r',
      paths: [script],
      inputs: [page],
      verify: 'node inspect.mjs',
    };
    const runner = new SandboxProcessRunner();
    const check = (generatedInputs?: Record<string, string>) =>
      verifyPublishedTask(
        runner,
        root,
        {...task, generatedInputs},
        {...task, files},
        task.verify,
      );
    writeFileSync(join(root, page), content);
    await assert.rejects(check(), /separate file review/);
    const result = await check({[page]: digest});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.inputs[page], digest);
    assert.deepEqual(Object.keys(result.inputs).sort(), [
      page,
      'images/card.png',
      'images/cover photo.png',
      'images/item.png',
    ]);
    const forbidden = '<img src="credentials.png">';
    writeFileSync(join(root, page), forbidden);
    await assert.rejects(check({[page]: sha256Text(forbidden)}), /permitted/);
    writeFileSync(join(root, page), content);
    linkSync(join(root, 'images/card.png'), join(root, 'second.png'));
    await assert.rejects(check({[page]: digest}), /separate file review/);
    assert.equal(existsSync(result.stdout.trim()), false);
    writeFileSync(join(root, page), 'replacement');
    await assert.rejects(check({[page]: digest}), /Generated input changed/);
    linkSync(join(root, page), join(root, 'alias.html'));
    await assert.rejects(
      check({[page]: sha256Text('replacement')}),
      /separate file review/,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('a local candidate cannot overwrite a concurrent edit or publish half a task', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'local-task-'));
  try {
    const first = join(workspace, 'module.mjs');
    const other = join(workspace, 'view.mjs');
    writeFileSync(first, 'original');
    writeFileSync(other, 'before');
    const original = new Map([
      ['module.mjs', 'original'],
      ['view.mjs', 'before'],
    ]);
    const next = new Map([
      ['module.mjs', 'proposal'],
      ['view.mjs', 'new view'],
    ]);
    writeFileSync(other, 'concurrent');
    assert.throws(
      () => publishLocalSources(workspace, original, next),
      /changed/,
    );
    assert.equal(readFileSync(first, 'utf8'), 'original');
    assert.equal(readFileSync(other, 'utf8'), 'concurrent');
    original.set('view.mjs', 'concurrent');
    next.set('../outside.mjs', 'outside');
    assert.throws(
      () => publishLocalSources(workspace, original, next),
      /changed|path/,
    );
    assert.equal(readFileSync(first, 'utf8'), 'original');
    assert.equal(readFileSync(other, 'utf8'), 'concurrent');
    linkSync(first, join(workspace, 'alias.mjs'));
    assert.throws(() => readLocalSource(workspace, 'module.mjs'), /review/);
  } finally {
    rmSync(workspace, {recursive: true, force: true});
  }
});

test('a published task check sees its own inputs and rejects drift', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'local-verification-'));
  const path = 'check.mjs';
  const source = [
    "import {createRequire} from 'node:module';",
    "const read = createRequire(import.meta.url)('./view.js');",
    "if (read() !== 37) throw Error('wrong input');",
    'if (process.argv.length > 2) {',
    "  if (process.argv[2] !== '--out' || !['.isolated/stock/summary.json', '.isolated/stock/partial.json', '.isolated/stock/issues.json'].includes(process.argv[3])) process.exit(7);",
    "  const report = process.argv[3].endsWith('partial.json')",
    "    ? {passed: true, steps: [{name:'Open stock row', status:'fail', reason:'overlay intercepts pointer events'}]}",
    "    : process.argv[3].endsWith('issues.json') ? {passed:false,errors:['missing cost','bad count']} : {passed: false, error: 'input mismatch'};",
    "  (await import('node:fs')).writeFileSync(process.argv[3], JSON.stringify(report));",
    '}',
    'console.log(process.cwd());',
  ].join('\n');
  const data = 'items.json';
  const script = 'module.exports = () => require("./items.json").n;';
  const task = {
    workflowId: 'wf',
    code: '1',
    revision: 'rev',
    paths: [path, 'view.js'],
    inputs: [data],
    verify: 'node check.mjs',
  };
  try {
    writeFileSync(join(workspace, data), '{"n":37}');
    const files = publishLocalSources(
      workspace,
      new Map(task.paths.map(file => [file, null])),
      new Map([
        [path, source],
        ['view.js', script],
      ]),
    );
    const output = {...task, files};
    const runner = new SandboxProcessRunner();
    const verify = (command = task.verify) =>
      verifyPublishedTask(runner, workspace, task, output, command);
    const check = await verify();
    assert.equal(check.exitCode, 0, check.stderr);
    assert.notEqual(check.stdout.trim(), workspace);
    assert.equal(existsSync(check.stdout.trim()), false);
    assert.deepEqual(Object.keys(check.inputs), [data]);
    const precheck = 'validate.mjs';
    const pair = {
      ...task,
      inputs: [data, precheck],
      verify: 'node validate.mjs && node check.mjs',
    };
    const runPair = () =>
      verifyPublishedTask(runner, workspace, pair, output, pair.verify);
    writeFileSync(join(workspace, precheck), 'process.exit(19)');
    const stopped = await runPair();
    assert.equal(stopped.exitCode, 19);
    assert.equal(stopped.stdout, '');
    writeFileSync(join(workspace, precheck), 'console.log("validated");');
    const completed = await runPair();
    assert.equal(completed.exitCode, 0, completed.stderr);
    assert.match(completed.stdout, /^validated/);
    assert.notEqual(completed.inputStamp, stopped.inputStamp);
    await assert.rejects(
      verifyPublishedTask(
        runner,
        workspace,
        {...pair, inputs: [data]},
        output,
        pair.verify,
      ),
      /scoped check/,
    );
    const chained = 'node --check view.js && node check.mjs';
    const preflight = (verify: string) =>
      verifyPublishedTask(runner, workspace, {...task, verify}, output, verify);
    assert.equal((await preflight(chained)).exitCode, 0);
    await assert.rejects(
      preflight('node --check other.js && node check.mjs'),
      /direct scoped/,
    );
    await assert.rejects(
      preflight('node other.js && node check.mjs'),
      /direct scoped/,
    );
    await assert.rejects(verify('node check.mjs && node other.js'), /command/i);
    const checkWithReport = (file: string) => {
      const verify = 'node check.mjs --out ' + file;
      return verifyPublishedTask(
        runner,
        workspace,
        {...task, verify},
        output,
        verify,
      );
    };
    const report = '.isolated/stock/summary.json';
    const reported = await checkWithReport(report);
    assert.equal(reported.exitCode, 0, reported.stderr);
    assert.equal(reported.report?.error, 'input mismatch');
    const issues = await checkWithReport('.isolated/stock/issues.json');
    assert.match(issues.report?.error ?? '', /missing cost.*bad count/);
    const partial = await checkWithReport('.isolated/stock/partial.json');
    assert.equal(partial.exitCode, 0);
    assert.match(
      partial.report?.error ?? '',
      /Open stock row.*overlay intercepts pointer events/,
    );
    const inputStamp = () =>
      checkInputStamp(workspace, check.inputs, task.paths, task.verify);
    assert.equal(check.inputStamp, inputStamp());
    assert.equal(existsSync(join(workspace, report)), false);
    for (const unsafe of [
      '../out.json',
      '/outside.json',
      'C:/outside.json',
      '.isolated/../../out.json',
      'private-key.json',
      'iTeMs.json',
      'x.json --import y.js',
    ])
      await assert.rejects(checkWithReport(unsafe), /relative JSON report/);
    const outside = {...task, paths: ['view.js'], verify: 'node ../check.mjs'};
    await assert.rejects(
      verifyPublishedTask(
        runner,
        workspace,
        outside,
        {...outside, files: {'view.js': files['view.js']!}},
        outside.verify,
      ),
      /not a permitted check source/i,
    );
    await assert.rejects(
      verifyPublishedTask(
        runner,
        workspace,
        {...task, inputs: ['credentials.json']},
        output,
        task.verify,
      ),
      /permitted/i,
    );
    writeFileSync(join(workspace, 'package.json'), '{"type":"module"}');
    assert.notEqual(check.inputStamp, inputStamp());
    assert.notEqual((await verify()).exitCode, 0);
    writeFileSync(join(workspace, 'package.json'), '{}');
    const pending = verify();
    writeFileSync(join(workspace, data), '{"n":0}');
    await assert.rejects(pending, /changed/i);
    assert.notEqual((await verify()).exitCode, 0);
    writeFileSync(join(workspace, path), 'process.exit(0)');
    await assert.rejects(verify(), /changed/i);
  } finally {
    rmSync(workspace, {recursive: true, force: true});
  }
});
