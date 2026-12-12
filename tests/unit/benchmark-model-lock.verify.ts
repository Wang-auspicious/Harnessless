import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join, resolve} from 'node:path';
import process from 'node:process';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {runNativeApiSession} from '../../src/main/providers/native-api.ts';
import {
  BENCHMARK_DESKTOP_VIEW_ENV,
  assertBenchmarkLocalModel,
  assertBenchmarkRestRoute,
  BENCHMARK_MODEL_LOCK_ENV,
  BENCHMARK_MODEL_LOCK_VALUE,
  BENCHMARK_PI_MODEL,
  benchmarkModelLocked,
  readBenchmarkModelEvidence,
  recordBenchmarkPiResult,
} from '../../src/main/providers/benchmark-model-lock.ts';
import {
  buildInteractivePtySpec,
  invokeLocalCli,
} from '../../src/main/providers/local-cli-discovery.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

const blocked = {code: 'POLICY_DENIED'};

test('opt-in benchmark rejects invalid flags, other CLI models, interactive sessions and legacy adapters', async () => {
  const prior = process.env[BENCHMARK_MODEL_LOCK_ENV];
  const dir = mkdtempSync(join(tmpdir(), 'harnessless-benchmark-guard-'));
  try {
    delete process.env[BENCHMARK_MODEL_LOCK_ENV];
    assert.equal(assertBenchmarkLocalModel('codex', 'other'), false);
    assert.doesNotThrow(() => assertBenchmarkRestRoute('POST', '/api/tasks'));
    process.env[BENCHMARK_MODEL_LOCK_ENV] = 'another-model';
    assert.throws(() => new ForgeRuntime({dataDir: dir}), {
      code: 'VALIDATION_ERROR',
    });
    process.env[BENCHMARK_MODEL_LOCK_ENV] = BENCHMARK_MODEL_LOCK_VALUE;
    assert.equal(benchmarkModelLocked(), true);
    assert.equal(assertBenchmarkLocalModel('pi', BENCHMARK_PI_MODEL), true);
    await assert.rejects(
      invokeLocalCli({cliId: 'codex', userPrompt: 'private text'}),
      blocked,
    );
    await assert.rejects(
      invokeLocalCli({
        cliId: 'pi',
        model: 'deepseek-v4.1-flash',
        userPrompt: 'private text',
      }),
      blocked,
    );
    await assert.rejects(
      invokeLocalCli({cliId: 'pi', userPrompt: 'private text'}),
      blocked,
    );
    assert.throws(
      () => buildInteractivePtySpec('pi', {model: BENCHMARK_PI_MODEL}),
      blocked,
    );
    assert.throws(
      () =>
        assertBenchmarkRestRoute('POST', '/api/v4/sessions/a/swarm/dispatch'),
      blocked,
    );
    assert.throws(
      () => assertBenchmarkRestRoute('GET', '/api/v4/bootstrap'),
      blocked,
    );
    const previousView = process.env[BENCHMARK_DESKTOP_VIEW_ENV];
    try {
      process.env[BENCHMARK_DESKTOP_VIEW_ENV] = '1';
      assert.doesNotThrow(() =>
        assertBenchmarkRestRoute('GET', '/api/v4/bootstrap'),
      );
      assert.throws(
        () => assertBenchmarkRestRoute('POST', '/api/v4/terminals'),
        blocked,
      );
      assert.throws(
        () => assertBenchmarkRestRoute('GET', '/api/v4/workspace/file'),
        blocked,
      );
    } finally {
      if (previousView === undefined)
        delete process.env[BENCHMARK_DESKTOP_VIEW_ENV];
      else process.env[BENCHMARK_DESKTOP_VIEW_ENV] = previousView;
    }
    await assert.rejects(
      runNativeApiSession({} as never, {} as never, () => null),
      blocked,
    );
    assert.doesNotMatch(
      JSON.stringify(readBenchmarkModelEvidence()),
      /private text/,
    );
  } finally {
    if (prior === undefined) delete process.env[BENCHMARK_MODEL_LOCK_ENV];
    else process.env[BENCHMARK_MODEL_LOCK_ENV] = prior;
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Pi attestation requires a completed assistant event with the exact model on the entire stream', () => {
  const event = (
    provider: string,
    model: string,
    stopReason = 'stop',
  ): string =>
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        provider,
        model,
        stopReason,
        content: [{type: 'text', text: 'sensitive fixture output'}],
      },
    });
  const good = event('opencode-go', 'deepseek-v4.1-flash');
  const successful = {ok: true, timedOut: false, durationMs: 91};
  assert.equal(recordBenchmarkPiResult(good, successful), 'ok');
  assert.equal(recordBenchmarkPiResult('plain text', successful), 'unattested');
  assert.equal(
    recordBenchmarkPiResult(
      event('opencode-go', 'deepseek-v4.1-flash', 'length'),
      successful,
    ),
    'unattested',
  );
  assert.equal(
    recordBenchmarkPiResult(
      `${event('opencode-go', 'another')}\n${good}`,
      successful,
    ),
    'model-mismatch',
  );
  assert.equal(
    recordBenchmarkPiResult(good, {...successful, ok: false}),
    'failed',
  );
  assert.equal(
    recordBenchmarkPiResult('', {...successful, ok: false, timedOut: true}),
    'timeout',
  );
  assert.doesNotMatch(
    JSON.stringify(readBenchmarkModelEvidence()),
    /sensitive fixture output/,
  );
});

test(
  'benchmark driver uses authenticated product REST, validates scoped edits and resumes one session over process restart',
  {timeout: 180_000},
  async () => {
    const dir = mkdtempSync(
      join(tmpdir(), 'harnessless-product-benchmark-fixture-'),
    );
    const exec = promisify(execFile);
    const appData = join(dir, 'appdata');
    const bin = join(appData, 'npm');
    const output = join(dir, 'runs');
    const input = join(dir, '需求.txt');
    const isWindows = process.platform === 'win32';
    try {
      mkdirSync(bin, {recursive: true});
      const shim = isWindows ? join(bin, 'fixture.cjs') : join(bin, 'pi');
      writeFileSync(
        shim,
        `${isWindows ? '' : '#!/usr/bin/env node\n'}
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
if (!['--no-extensions', '--no-context-files', '--no-tools'].every(flag => args.includes(flag)) ||
    option('--provider') !== 'opencode-go' || option('--model') !== 'deepseek-v4.1-flash') process.exit(10);
if (args.at(-1) !== '-p') process.exit(14);
const input = require('node:fs').readFileSync(0, 'utf8');
if (!args.includes('--system-prompt') || args.includes('--append-system-prompt')) process.exit(12);
const instructions = require('node:fs').readFileSync(option('--system-prompt'), 'utf8');
if (input.includes('第一条隔离问题') && /直接调用真实工具|Use your real tools/.test(instructions)) process.exit(13);
if (input.includes('续问检查') && !input.includes('第一条隔离问题')) process.exit(11);
const drift = input.includes('错误身份探针');
const appendix = '长正文'.repeat(14000)+'正文尾标';
if (input.includes('核对长文') && !input.includes(appendix)) process.exit(15);
(async()=>{
if(input.includes('第一条隔离问题') && !input.includes('续问检查') && !drift) {
 const res = await fetch(process.env.HARNESSLESS_BRIDGE_URL+'/tool-call',{method:'POST',
   headers:{'Content-Type':'application/json','X-Harnessless-Bridge-Token':process.env.HARNESSLESS_BRIDGE_TOKEN},
   body:JSON.stringify({tool:'plan_update',callId:'benchmark-plan',args:{items:[{phase:'Verification',content:'Read project brief',status:'completed'}]}})});
 if(!res.ok || !(await res.json()).ok) process.exit(16);
}
const chatText = '这是隔离夹具的回复。';
const text = input.includes('核对长文') ? JSON.stringify([{path:'README.md',replacements:[{before:'正文尾标',after:'核对通过'}]}])
  : input.includes('空仓实现') ? JSON.stringify([{path:'README.md',content:'# 隔离交付\\n'+appendix}]) : chatText;
process.stdout.write(JSON.stringify({type: 'message_end', message: {role: 'assistant', provider: 'opencode-go', model: drift ? 'unexpected-fixture-model' : 'deepseek-v4.1-flash', stopReason: 'stop', content: [{type:'text',text}]}}) + '\\n');
})().catch(()=>process.exit(17));
`,
        {mode: 0o700},
      );
      if (isWindows) {
        const dist = join(
          bin,
          'node_modules',
          '@mariozechner',
          'pi-coding-agent',
          'dist',
        );
        mkdirSync(dist, {recursive: true});
        writeFileSync(join(dist, 'cli.js'), readFileSync(shim));
        writeFileSync(
          join(bin, 'pi.cmd'),
          '"node" "%dp0%\\fixture.cjs" %*\r\n',
        );
      }
      const env = {
        ...process.env,
        APPDATA: appData,
        LOCALAPPDATA: appData,
        PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`,
      };
      const script = resolve(
        import.meta.dirname,
        '../../scripts/benchmark-product.mjs',
      );
      const invoke = async (
        text: string,
        flags: string[] = [],
      ): Promise<string> => {
        writeFileSync(input, text);
        return (
          await exec(
            process.execPath,
            [script, '--input', input, '--output-dir', output, ...flags],
            {
              env,
              timeout: 60_000,
              windowsHide: true,
            },
          )
        ).stdout;
      };
      const readReports = (run: string): Record<string, unknown>[] =>
        readdirSync(run)
          .filter(name => name.startsWith('result-'))
          .map(
            name =>
              JSON.parse(readFileSync(join(run, name), 'utf8')) as Record<
                string,
                unknown
              >,
          );

      // The output directory can itself live beneath an existing Git project.
      await exec('git', ['init', '-b', 'main'], {cwd: dir});
      await exec(
        'git',
        [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          'commit',
          '--allow-empty',
          '-m',
          'parent',
        ],
        {cwd: dir},
      );
      const parentHead = (
        await exec('git', ['rev-parse', 'HEAD'], {cwd: dir})
      ).stdout.trim();
      assert.match(
        await invoke('第一条隔离问题。', ['--export-reply']),
        /基准运行通过/,
      );
      const runDir = join(output, readdirSync(output)[0]!);
      const ownedRepo = join(runDir, 'repo');
      const ownedRoot = (
        await exec('git', ['rev-parse', '--show-toplevel'], {cwd: ownedRepo})
      ).stdout.trim();
      assert.equal(resolve(ownedRoot), resolve(ownedRepo));
      await assert.rejects(
        exec('git', ['cat-file', '-e', parentHead], {cwd: ownedRepo}),
      );
      const first = readReports(runDir)[0]!;
      assert.equal(first['status'], 'passed');
      assert.deepEqual(
        (first['chiefReceipts'] as {action: string}[]).map(r => r.action),
        ['tool', 'final'],
      );
      const lockedCalls = readFileSync(
        join(runDir, String(first['modelEvidence'])),
        'utf8',
      )
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      assert.equal(lockedCalls.length, 1);
      assert.equal(
        (first['chiefReceipts'] as {tool: string}[])[0]!.tool,
        'plan_update',
      );
      assert.ok(
        lockedCalls.every(
          call =>
            call.chiefSource.postId === first['postId'] &&
            call.chiefSource.phase === 'decision' &&
            call.outcome === 'ok' &&
            call.actualModels[0] === BENCHMARK_PI_MODEL,
        ),
      );

      assert.match(
        readFileSync(join(runDir, String(first['replyFile'])), 'utf8'),
        /夹具的回复/,
      );
      // Verify rejection against the real first-run SQLite journal, without invoking a model.
      await exec(
        process.execPath,
        [
          '--experimental-strip-types',
          '--input-type=module',
          '-e',
          `
        import assert from 'node:assert/strict';
        import {DatabaseSync} from 'node:sqlite';
        import {readFileSync} from 'node:fs';
        import {verifyChiefReceipts} from './scripts/benchmark-chief-receipts.mjs';
        const [dbPath,postId,modelFile]=process.argv.slice(1),db=new DatabaseSync(dbPath,{readOnly:true});
        try {
        const get=id=>db.prepare('SELECT id,session_id AS sessionId,channel_id AS channelId,author_kind AS authorKind,author_id AS authorId,content,model_label AS modelLabel,attachments_json AS attachments FROM v4_collab_posts WHERE id=?').get(id);
        const answerId=db.prepare("SELECT json_extract(payload_json,'$.postId') AS reply_id FROM session_journal_entries WHERE kind='turn_completed' AND turn_id=?").get(postId).reply_id;
        const posted={post:get(postId),detail:{posts:[get(answerId)]}};
        posted.detail.posts[0].attachments=JSON.parse(posted.detail.posts[0].attachments);
        const receipts=readFileSync(modelFile,'utf8').trim().split('\\n').map(s=>JSON.parse(s));
        verifyChiefReceipts(db,posted,receipts,0);
        assert.throws(()=>verifyChiefReceipts(db,posted,receipts.slice(1),0));
        assert.throws(()=>verifyChiefReceipts(db,posted,[...receipts,receipts[0]],0));
        assert.throws(()=>verifyChiefReceipts(db,posted,receipts.map(r=>({...r,chiefSource:{...r.chiefSource,postId:'different'}})),0));
        assert.throws(()=>verifyChiefReceipts(db,posted,receipts.map(r=>({...r,actualModels:['other-model']})),0));
        posted.detail.posts[0].content+='tampered';
        assert.throws(()=>verifyChiefReceipts(db,posted,receipts,0));
        } finally { db.close(); }
      `,
          join(runDir, 'data', 'harnessless.sqlite'),
          String(first['postId']),
          join(runDir, String(first['modelEvidence'])),
        ],
        {cwd: resolve(import.meta.dirname, '../..'), windowsHide: true},
      );
      await invoke('续问检查。', ['--resume', runDir]);
      await assert.rejects(invoke('错误身份探针。', ['--resume', runDir]));
      const reports = readReports(runDir);
      assert.equal(reports.length, 3);
      assert.ok(
        reports.every(report => report['sessionId'] === first['sessionId']),
      );
      const failed = reports.find(report => report['status'] === 'failed');
      assert.ok(failed);
      const evidence = readFileSync(
        join(runDir, String(failed['modelEvidence'])),
        'utf8',
      );
      assert.match(evidence, /model-mismatch/);
      assert.match(evidence, /unexpected-fixture-model/);
      assert.doesNotMatch(evidence, /错误身份探针|第一条隔离问题|夹具的回复/);

      renameSync(
        join(ownedRepo, '.git'),
        join(ownedRepo, 'saved-git-metadata'),
      );
      await assert.rejects(
        invoke('不得继承父仓。', [
          '--resume',
          runDir,
          '--base-commit',
          parentHead,
        ]),
      );
      assert.equal(
        (await exec('git', ['rev-parse', 'HEAD'], {cwd: dir})).stdout.trim(),
        parentHead,
      );
      renameSync(
        join(ownedRepo, 'saved-git-metadata'),
        join(ownedRepo, '.git'),
      );

      await invoke('空仓实现。', [
        '--mode',
        'edit',
        '--scope',
        'README.md',
        '--verify-command',
        'git diff --check',
      ]);
      const editDir = readdirSync(output)
        .map(name => join(output, name))
        .find(path => path !== runDir)!;
      const edit = readReports(editDir)[0]!;
      assert.equal(edit['productStatus'], 'done');
      const artifact = edit['artifact'] as {commit: string; files: string[]};
      assert.deepEqual(artifact.files, ['README.md']);
      assert.match(
        (
          await exec('git', ['show', `${artifact.commit}:README.md`], {
            cwd: join(editDir, 'repo'),
          })
        ).stdout,
        /隔离交付/,
      );
      await invoke('核对长文，并把末尾标记更新为核对通过。', [
        '--mode',
        'edit',
        '--scope',
        'README.md',
        '--resume',
        editDir,
        '--base-commit',
        artifact.commit,
      ]);
      const updated = readReports(editDir).find(
        report => report['baseCommit'] === artifact.commit,
      );
      assert.equal(updated?.['status'], 'passed');
      const updatedCommit = (updated?.['artifact'] as {commit: string}).commit;
      const readme = await exec('git', ['show', `${updatedCommit}:README.md`], {
        cwd: join(editDir, 'repo'),
      });
      assert.match(readme.stdout.trimEnd(), /核对通过$/);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  },
);
