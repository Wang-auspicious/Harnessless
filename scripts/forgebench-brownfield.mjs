/** Track A. The benchmark supplies the fixtures; one ordinary Chief conversation drives the product. */
import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {parseArgs, promisify} from 'node:util';
import {productSourceDigest} from './benchmark-source.mjs';
import {requestBenchmarkJson} from './benchmark-http.ts';
import {prepareDelivery, reviewDelivery} from './delivery-meetings.mjs';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';
import {
  BENCHMARK_MODEL_LOCK_VALUE,
  BENCHMARK_PI_MODEL,
  readBenchmarkModelEvidence,
} from '../src/main/providers/benchmark-model-lock.ts';

const gitExec = promisify(execFile);
const git = async (cwd, ...args) =>
  (
    await gitExec('git', args, {
      cwd,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    })
  ).stdout.trim();
const {values} = parseArgs({
  options: {
    spec: {type: 'string'},
    output: {type: 'string'},
    work: {type: 'string'},
    resume: {type: 'string'},
    collaboration: {type: 'boolean'},
  },
});
if (!values.spec || !values.output || !values.work)
  throw Error('需要 --spec 配置、--output 新证据目录及 --work 工作目录');
const cfg = JSON.parse(await readFile(resolve(values.spec), 'utf8'));
if (
  cfg.projects.length !== 3 ||
  new Set(cfg.projects.map(p => p.name)).size !== 3
)
  throw Error('需要三个不同的真实工程');
const out = resolve(values.output);
await mkdir(out, {recursive: false});
const staging = resolve(values.work);
await mkdir(staging, {recursive: true});
const run = values.resume
  ? resolve(values.resume)
  : await mkdtemp(join(staging, 'a-'));
const dataDir = join(run, 'data');
process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = BENCHMARK_MODEL_LOCK_VALUE;
process.env.HARNESSLESS_BENCHMARK_VERIFY_SECONDS = '900';
process.env.HARNESSLESS_BENCHMARK_MODEL_SECONDS = '900';
process.env.GOMAXPROCS ??= '2';
const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
const report = {
  来源: values.collaboration
    ? '单实例，Codex 受托先收件、开工会后正式派工'
    : '单实例、一个总管收件箱、一条人类请求',
  开始: new Date().toISOString(),
  模型: BENCHMARK_PI_MODEL,
  项目: [],
  错误: [],
  完成: false,
};
const save = () =>
  writeFile(join(out, '三仓工单.json'), JSON.stringify(report, null, 2) + '\n');
const post = (path, body) =>
  requestBenchmarkJson(runtime.httpServer.apiBaseUrl + path, {
    token: runtime.httpServer.sessionToken,
    body,
    signal: globalThis.AbortSignal.timeout(3600000),
  });
report.产品源码SHA256 = await productSourceDigest(process.cwd());
report.基线提交 = await git(process.cwd(), 'rev-parse', 'HEAD');
await save();
const regs = [];
try {
  await runtime.start();
  for (const def of cfg.projects) {
    const apiName = def.name;
    const localPath = join(run, apiName);
    if (values.resume) {
      if ((await git(localPath, 'rev-parse', 'HEAD')) !== def.sha)
        throw Error(apiName + ' 的恢复基线不符');
      const session = runtime.store.v4
        .listSessions('benchmark')
        .find(s => s.workspacePath === localPath);
      if (!session) throw Error('找不到原始隔离会话 ' + apiName);
      runtime.master.registerChiefBenchmarkSession(session.id);
      regs.push({def, localPath, session});
      continue;
    }

    await git(
      run,
      'clone',
      '--quiet',
      '--no-hardlinks',
      resolve(def.gold),
      localPath,
    );
    await git(localPath, 'checkout', '--quiet', '--detach', def.sha);
    if ((await git(localPath, 'rev-parse', 'HEAD')) !== def.sha)
      throw Error(apiName + ' 固定基线不符');
    const hub = await post('/api/hubs', {
      name: apiName,
      rootPath: localPath,
      permissionTier: 'supervised',
    });
    await post('/api/repositories', {
      hubId: hub.id,
      name: apiName,
      tier: 'service',
      localPath,
      boundedContext: '独立实测',
      verifyCommand: def.command,
    });
    const opened = await post('/api/v4/onboard-folder', {
      folderPath: localPath,
      title: apiName,
      language: 'zh-CN',
      executionMode: 'live',
    });
    runtime.master.registerChiefBenchmarkSession(opened.session.id);
    regs.push({def, localPath, session: opened.session});
  }
  let goal =
    cfg.introduction +
    '\n\n' +
    (
      await Promise.all(
        regs.map(
          async ({def}) =>
            def.name + '\n' + (await readFile(def.request, 'utf8')).trim(),
        ),
      )
    ).join('\n\n');
  const inbox = runtime.master.openBotInbox('zh-CN');
  if (values.collaboration) {
    if (values.resume) throw Error('协作演示须从独立空数据库开始');
    const intake =
      '请先只读确认 ' +
      regs.map(r => r.def.name).join('、') +
      ' 三个真实项目的工单已经收到，列出接下来如何检查实施与验收证据。当前只做收件与澄清；开工会后我会正式派工。\n\n' +
      (
        await Promise.all(
          regs.map(
            async r =>
              r.def.name +
              '\n' +
              (await readFile(r.def.request, 'utf8')).trim(),
          ),
        )
      ).join('\n\n');
    const received = await post(
      '/api/v4/sessions/' + inbox.session.id + '/collab/posts',
      {requestId: randomUUID(), content: intake, language: 'zh-CN'},
    );
    report.立项源帖 = received.post.id;
    report.立项原文 = intake;
    await save();
    const preparation = await prepareDelivery(runtime, regs, goal);
    report.开工实录 = preparation.meetings;
    goal = preparation.instruction;
  }
  report.原始指令 = goal;
  const original = values.resume
    ? runtime.store.db
        .prepare(
          "SELECT q.request_id, p.id FROM v4_collab_posts p JOIN v4_collab_post_requests q ON q.post_id=p.id WHERE p.session_id=? AND p.author_kind='human' AND p.content=?",
        )
        .get(inbox.session.id, goal)
    : null;
  if (values.resume && !original)
    throw Error('没有找到与此工单原文匹配的请求回执，不会重复发送');
  const requestId = original?.request_id || randomUUID();
  report.请求键 = requestId;
  await save();
  let answer;
  try {
    answer = await post(
      '/api/v4/sessions/' + inbox.session.id + '/collab/posts',
      {content: goal, language: 'zh-CN', requestId},
    );
    if (
      values.resume &&
      runtime.store.db
        .prepare(
          "SELECT 1 FROM v4_collab_unread_queue WHERE post_id=? AND status='queued'",
        )
        .get(answer.post.id)
    ) {
      await runtime.master.collab.drainUnreadQueue(
        inbox.session.id,
        answer.post.id,
        false,
        true,
      );
    }
  } catch (error) {
    report.错误.push('总管返回前中断：' + String(error));
    const accepted = runtime.store.db
      .prepare(
        'SELECT post_id AS id FROM v4_collab_post_requests WHERE request_id=?',
      )
      .get(requestId);
    if (!accepted) throw error;
    answer = {post: accepted};
  }
  report.源帖 = answer.post.id;
  const db = runtime.store.db;
  report.人类发帖数 = db
    .prepare(
      "SELECT COUNT(*) AS n FROM v4_collab_posts WHERE session_id=? AND author_kind='human'",
    )
    .get(inbox.session.id).n;
  report.工具回执 = db
    .prepare(
      'SELECT name,state FROM v4_chief_tool_calls WHERE post_id=? ORDER BY rowid',
    )
    .all(answer.post.id);
  report.回复 = db
    .prepare(
      "SELECT content FROM v4_collab_posts WHERE session_id=? AND author_kind='agent' AND rowid>(SELECT rowid FROM v4_collab_posts WHERE id=?) ORDER BY rowid",
    )
    .all(inbox.session.id, answer.post.id)
    .map(r => r.content);
  const intervals = [];
  for (const {def, localPath, session} of regs) {
    const result = {工程: def.name, 基线: def.sha, 已验证: false};
    report.项目.push(result);
    try {
      const threads = db
        .prepare(
          'SELECT id,branch FROM chief_threads WHERE source_post_id=? AND repo_id=?',
        )
        .all(answer.post.id, session.repoId);
      if (threads.length !== 1)
        throw Error('期望一条所属线程，实查 ' + threads.length);
      const t = threads[0];
      const events = db
        .prepare(
          'SELECT kind,data_json,created_at FROM chief_thread_events WHERE thread_id=? ORDER BY id',
        )
        .all(t.id)
        .map(e => ({
          kind: e.kind,
          data: JSON.parse(e.data_json),
          at: e.created_at,
        }));
      const done = events
        .filter(e => e.kind === 'worker-end' && e.data.artifact?.commitSha)
        .at(-1);
      if (!done) throw Error('没有真实写入候选');
      const start = events.find(
        e =>
          e.kind === 'worker-start' && e.data.workerId === done.data.workerId,
      );
      if (!start) throw Error('缺少开始事件');
      intervals.push([Date.parse(start.at), Date.parse(done.at)]);
      const art = done.data.artifact;
      result.线程 = t.id;
      result.候选 = art.commitSha;
      result.原生门禁 = art.verification;
      result.工人开始 = start.at;
      result.工人结束 = done.at;
      result.用量 = done.data.usage;
      const changed = (
        await git(localPath, 'diff', '--name-only', def.sha, art.commitSha)
      )
        .split('\n')
        .filter(Boolean)
        .sort();
      if (JSON.stringify(changed) !== JSON.stringify([...def.scope].sort()))
        throw Error('实际改动文件与工单授权集合不符');
      if (
        art.verification.exitCode !== 0 ||
        art.verification.command !== def.command
      )
        throw Error('原生门禁没有匹配已登记命令');
      const ref = 'refs/heads/benchmark-delivery-' + def.name.toLowerCase();
      await git(localPath, 'update-ref', ref, art.commitSha);
      const bundle = join(out, def.name + '.bundle');
      await git(localPath, 'bundle', 'create', bundle, ref, '^' + def.sha);
      const independent = await mkdtemp(join(run, 'review-' + def.name + '-'));
      await git(run, 'clone', '--quiet', '--no-local', def.gold, independent);
      await git(independent, 'fetch', '--quiet', bundle, ref);
      await git(independent, 'checkout', '--quiet', '--detach', 'FETCH_HEAD');
      if ((await git(independent, 'rev-parse', 'HEAD')) !== art.commitSha)
        throw Error('独立检出的 SHA 不符');
      const verified = await runtime.runner.runCommandString(
        def.command,
        independent,
        900000,
        [],
        undefined,
        {repositoryRoot: localPath},
      );
      const log = verified.stdout + '\n' + verified.stderr;
      await writeFile(join(out, def.name + '-独立门禁.log'), log);
      result.独立验收 = {
        命令: def.command,
        退出码: verified.exitCode,
        超时: verified.timedOut,
        日志SHA256: createHash('sha256').update(log).digest('hex'),
        耗时毫秒: verified.durationMs,
      };
      result.原仓干净 =
        !(await git(localPath, 'status', '--porcelain')) &&
        (await git(localPath, 'rev-parse', 'HEAD')) === def.sha;
      result.已验证 =
        verified.exitCode === 0 && !verified.timedOut && result.原仓干净;
    } catch (error) {
      result.错误 = String(error);
    }
    if (values.collaboration) {
      const changes = result.候选
        ? await git(localPath, 'diff', '--no-ext-diff', def.sha, result.候选)
        : '尚无候选';
      const output = await readFile(
        join(out, def.name + '-独立门禁.log'),
        'utf8',
      ).catch(() => '未获得独立门禁日志');
      result.交付会 = await reviewDelivery(
        runtime,
        result,
        session.id,
        JSON.stringify(result) +
          '\n\n' +
          changes.slice(0, 14000) +
          '\n\n' +
          output.slice(-4500),
      );
    }
    await save();
  }
  report.三方共同执行毫秒 =
    intervals.length === 3
      ? Math.max(
          0,
          Math.min(...intervals.map(x => x[1])) -
            Math.max(...intervals.map(x => x[0])),
        )
      : null;
  report.异厂商审校 = '未通过：本轮仅授权 DeepSeek 执行。';
  if (values.collaboration) {
    const final = (report.回复 ?? []).at(-1) ?? '';
    report.总管交付答复核对 =
      report.项目.every(p => p.候选 && final.includes(p.候选.slice(0, 7))) &&
      !final.includes('总管已停止');
  }
  report.当前测试范围通过 =
    report.人类发帖数 === (values.collaboration ? 2 : 1) &&
    report.三方共同执行毫秒 > 0 &&
    report.项目.every(p => p.已验证) &&
    (!values.collaboration || report.总管交付答复核对);
} catch (error) {
  report.错误.push(String(error));
} finally {
  report.模型回执 = readBenchmarkModelEvidence();
  if (values.resume) {
    const persisted = runtime.store.db
      .prepare(
        'SELECT receipt_json FROM v4_chief_model_receipts WHERE post_id=? ORDER BY rowid',
      )
      .all(report.源帖 ?? '');
    report.本帖持久模型回执 = persisted.map(r => JSON.parse(r.receipt_json));
  }
  report.结束 = new Date().toISOString();
  report.完成 = true;
  await save();
  await runtime.stop();
}
if (!report.当前测试范围通过) process.exitCode = 1;
