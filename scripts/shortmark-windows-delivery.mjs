import process from 'node:process';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';
import {BENCHMARK_MODEL_LOCK_VALUE} from '../src/main/providers/benchmark-model-lock.ts';
import {requestBenchmarkJson} from './benchmark-http.ts';
const [fixture, checksumFile, outArg] = process.argv.slice(2);
if (!fixture || !checksumFile || !outArg)
  throw Error('需要固定候选、Windows Go 解析出的模块散列以及全新的输出目录');
const out = resolve(outArg);
await mkdir(out);
const scratch = await mkdtemp(resolve('.isolated', '短链Windows回帖-'));
const repo = join(scratch, 'shortmark');
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], {encoding: 'utf8'}).trim();
git(scratch, 'clone', '--quiet', '--no-local', resolve(fixture), repo);
const base = git(repo, 'rev-parse', 'HEAD');
const checksums = (await readFile(checksumFile, 'utf8')).trim().split(/\r?\n/);
const old = new Set(
  (await readFile(join(repo, 'go.sum'), 'utf8')).trim().split(/\r?\n/),
);
const missing = checksums.filter(s => !old.has(s));
if (
  missing.length !== 4 ||
  !missing.every(x =>
    /^github\.com\/(mattn\/go-isatty|ncruces\/go-strftime) /.test(x),
  )
)
  throw Error('诊断结果不是预期的两个模块四条校验记录');
process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = BENCHMARK_MODEL_LOCK_VALUE;
process.env.GOPROXY = 'off';
process.env.GOTOOLCHAIN = 'local';
const runtime = new ForgeRuntime({
  dataDir: join(scratch, 'data'),
  seedDemoOnEmpty: false,
});
try {
  await runtime.start();
  const post = (path, body) =>
    requestBenchmarkJson(runtime.httpServer.apiBaseUrl + path, {
      token: runtime.httpServer.sessionToken,
      body,
      signal: globalThis.AbortSignal.timeout(900000),
    });
  const hub = await post('/api/hubs', {
    name: '短链 Windows',
    rootPath: repo,
    permissionTier: 'supervised',
  });
  const gate = 'go list -mod=readonly -deps modernc.org/sqlite';
  await post('/api/repositories', {
    hubId: hub.id,
    name: 'shortmark',
    tier: 'service',
    localPath: repo,
    boundedContext: 'Windows 原生短链服务',
    verifyCommand: gate,
  });
  const reg = await post('/api/v4/onboard-folder', {
    folderPath: repo,
    title: 'shortmark',
    language: 'zh-CN',
    executionMode: 'live',
  });
  runtime.master.registerChiefBenchmarkSession(reg.session.id);
  const inbox = runtime.master.openBotInbox('zh-CN');
  const prompt =
    '请在 shortmark 工程开一条单工人线程，实际修改 go.sum。Windows 从固定候选 ' +
    base +
    ' 只读编译时缺少 SQLite 依赖的散列。下面四行是我用该候选的 go.mod 和独立的临时 modfile 让 Go 本机离线解析后实际对比出的新增记录。仅在 go.sum 按 Go 的原有顺序补上这四行，保留其余校验项和版本。立即用登记的命令 ' +
    gate +
    ' 在 Windows 验证，并在本条对话以中文答复实际候选提交。\n\n' +
    missing.join('\n');
  const reply = await post(
    '/api/v4/sessions/' + inbox.session.id + '/collab/posts',
    {requestId: randomUUID(), language: 'zh-CN', content: prompt},
  );
  const db = runtime.store.db;
  const threads = db
    .prepare('SELECT id FROM chief_threads WHERE source_post_id=?')
    .all(reply.post.id);
  const events = threads.flatMap(t =>
    db
      .prepare(
        'SELECT kind,data_json,created_at FROM chief_thread_events WHERE thread_id=? ORDER BY id',
      )
      .all(t.id)
      .map(r => ({
        kind: r.kind,
        data: JSON.parse(r.data_json),
        at: r.created_at,
      })),
  );
  const messages = db
    .prepare(
      'SELECT id,author_kind,author_name,content,created_at FROM v4_collab_posts ORDER BY rowid',
    )
    .all();
  const done = events.findLast(
    e =>
      e.kind === 'worker-end' && e.data.artifact?.verification?.exitCode === 0,
  );
  const candidate = done?.data.artifact.commitSha;
  const record = {
    源帖: reply.post.id,
    原始提交: base,
    模型: done?.data.model ?? null,
    候选: candidate ?? null,
    验证命令: gate,
    消息: messages,
    工人事件: events,
  };
  if (candidate) {
    const ref = 'refs/heads/shortmark-windows';
    git(repo, 'update-ref', ref, candidate);
    git(repo, 'bundle', 'create', join(out, 'shortmark.bundle'), ref);
    record.差异 = git(repo, 'diff', base, candidate);
    if (git(repo, 'diff', '--name-only', base, candidate) !== 'go.sum')
      throw Error('改动超出授权');
    const exact = git(repo, 'show', candidate + ':go.sum').split(/\r?\n/);
    if (exact.join('\n') !== checksums.join('\n'))
      throw Error('候选校验文件与 Go 实际解析结果不一致');
  }
  await writeFile(join(out, '施工实录.json'), JSON.stringify(record, null, 2));
  if (!candidate) throw Error('未得到通过原生门禁的工人候选');
} finally {
  await runtime.stop();
}
