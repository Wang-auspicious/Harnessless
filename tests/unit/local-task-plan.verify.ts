import assert from 'node:assert/strict';
import {
  mkdtempSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
  linkSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {readLocalSource} from '../../src/main/spec-workflow/local-task-plan.ts';
import {SandboxProcessRunner} from '../../src/main/verification/sandbox/process-runner.ts';
import {
  publishLocalSources,
  verifyPublishedTask,
} from '../../src/main/spec-workflow/local-task-source.ts';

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
    await assert.rejects(verify('node check.mjs && node other.js'), /command/i);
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
