import {verifyChiefReceipts} from './benchmark-chief-receipts.mjs';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, realpath, writeFile} from 'node:fs/promises';
import {join, relative, resolve} from 'node:path';
import process from 'node:process';
import {parseArgs, promisify} from 'node:util';
import {
  BENCHMARK_MODEL_LOCK_ENV,
  BENCHMARK_MODEL_LOCK_VALUE,
  BENCHMARK_MODEL_SECONDS_ENV,
  BENCHMARK_VERIFY_SECONDS_ENV,
  benchmarkTimeoutMs,
  BENCHMARK_PI_MODEL,
  readBenchmarkModelEvidence,
} from '../src/main/providers/benchmark-model-lock.ts';
import {validFileScope} from '../src/main/bots/scoped-bot-edit.ts';
import {ForgeRuntime} from '../src/main/daemon/runtime.ts';
import {
  parseBotDelegation,
  scopedEditRevalidationCommand,
} from '../src/shared/bot-chat.ts';
import {sha256Text} from '../src/main/core/canonical-json.ts';
import {BenchmarkHttpError, requestBenchmarkJson} from './benchmark-http.ts';

const {AbortSignal} = globalThis;
const exec = promisify(execFile);
class RunError extends Error {}
const {values} = parseArgs({
  options: {
    help: {type: 'boolean'},
    input: {type: 'string'},
    mode: {type: 'string', default: 'chat'},
    repo: {type: 'string'},
    'output-dir': {type: 'string', default: 'benchmark-runs'},
    resume: {type: 'string'},
    scope: {type: 'string'},
    'verify-command': {type: 'string'},
    'base-commit': {type: 'string'},
    'resume-failed': {type: 'string'},
    'revalidate-only': {type: 'boolean'},
    'request-id': {type: 'string'},
    'model-timeout-seconds': {type: 'string'},
    'verify-timeout-seconds': {type: 'string'},
    'npm-offline': {type: 'boolean'},
    'export-reply': {type: 'boolean'},
    'natural-input': {type: 'boolean'},
  },
});

if (values.help) {
  process.stdout
    .write(`用法：node scripts/benchmark-product.mjs --input 需求.md [选项]
  --model-timeout-seconds 秒  单次模型调用预算，默认 300，可设 1–900。
  --verify-timeout-seconds 秒 仓库命令预算，默认 120，可设 1–3600。
  --mode chat|analysis|edit 默认 chat。analysis 核验 Bot 分工与汇总，edit 核验限定修改。
  --repo 本地仓库           复制该 Git 仓库的已提交内容。留空则创建空仓。
  --output-dir 输出目录     新一轮数据保存在该目录的独立子目录下。
  --resume 已有运行目录      复用该轮的工作区、数据库与会话，再发送一条消息。
  --scope 文件A,文件B        edit 所允许的相对文件路径，最多 4 个。
  --natural-input            在 edit 模式原样发送普通需求，--scope 仅用来独立核对产物范围。
  --verify-command 命令      新建 edit 空仓时必填，也可覆盖已有仓的自动探测。
  --npm-offline              缺少 npm 依赖时从本机缓存准备依赖，并重试原验证命令一次。
  --base-commit SHA         仅用于续跑。将隔离仓切至已产生的候选提交。
  --resume-failed 线程ID     在 --resume 的同一项目、基线和验证命令下续修失败提案，--scope 须包含带入文件。
  --revalidate-only          同时指定 --mode edit、--resume、--resume-failed。沿用保存的文件与门禁，不接受 --input 或 --scope，不调用模型。
  --request-id ID           重验的原消息请求标识。同一个 ID 重试传输，不重新运行门禁。
  --export-reply            另存产品回复文本。模型证据文件始终只含元数据。
`);
} else {
  await run().catch(error => {
    process.stderr.write(
      `${error instanceof RunError || error instanceof BenchmarkHttpError ? error.message : '基准运行未完成。'}\n`,
    );
    process.exitCode = 1;
  });
}

async function writeJson(file, content) {
  await writeFile(file, `${JSON.stringify(content, null, 2)}\n`, {mode: 0o600});
}

async function git(cwd, args) {
  try {
    return (
      await exec('git', args, {cwd, timeout: 120000, windowsHide: true})
    ).stdout.trim();
  } catch {
    throw new RunError('隔离 Git 仓库操作失败。');
  }
}

async function requireOwnedRepo(repo) {
  const [top, common] = await Promise.all([
    git(repo, ['rev-parse', '--show-toplevel']),
    git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  ]);
  const root = await realpath(repo);
  if (
    relative(root, await realpath(top)) ||
    relative(join(root, '.git'), await realpath(common))
  ) {
    throw new RunError(
      '候选目录没有独立的 Git 根与对象库，已停止；请重新创建这轮基准。',
    );
  }
}

function readSession(detail) {
  if (!detail.session?.id || !detail.channels?.[0]?.id) {
    throw new RunError('产品未返回可用的工程会话和频道。');
  }
  return {sessionId: detail.session.id, channelId: detail.channels[0].id};
}

async function run() {
  const revalidate = values['revalidate-only'] === true;
  if (
    (!values.input && !revalidate) ||
    !['chat', 'analysis', 'edit'].includes(values.mode)
  ) {
    throw new RunError('请指定 --input 和有效的 --mode。');
  }
  if (
    revalidate &&
    (!values['resume-failed'] ||
      values.input !== undefined ||
      values.scope !== undefined ||
      values['npm-offline'] ||
      values['natural-input'] ||
      values['verify-command'] !== undefined)
  ) {
    throw new RunError(
      '原提案重验沿用保存的提案及命令，请勿指定新的需求、文件范围、命令或依赖选项。',
    );
  }
  if (
    values['request-id'] !== undefined &&
    (!revalidate || !/^[a-z0-9][a-z0-9_-]{7,79}$/i.test(values['request-id']))
  ) {
    throw new RunError('--request-id 仅接受重验消息有效请求标识。');
  }
  if (values.resume && values.repo) {
    throw new RunError('续跑使用该轮已配置的仓库。');
  }
  if (values['npm-offline'] && values.mode !== 'edit') {
    throw new RunError('--npm-offline 仅用于限定文件的修改。');
  }
  if (
    values['natural-input'] &&
    (values.mode !== 'edit' || values['npm-offline'] || values['resume-failed'])
  ) {
    throw new RunError(
      '原样派工只用于普通 edit 需求，不能通过参数添加离线准备或失败续修指令。',
    );
  }
  if (
    values['resume-failed'] &&
    (values.mode !== 'edit' ||
      !values.resume ||
      values['base-commit'] ||
      !/^(?:sw|wk)-[a-f0-9]{8}$/i.test(values['resume-failed']))
  ) {
    throw new RunError(
      '--resume-failed 需要 --resume、--mode edit 和失败线程 ID，不能切换基线。',
    );
  }
  if (values['verify-command'] && values['verify-command'].length > 512) {
    throw new RunError('验证命令不得超过 512 字符。');
  }
  if (
    values['base-commit'] &&
    (!values.resume || !/^[a-f0-9]{40,64}$/i.test(values['base-commit']))
  ) {
    throw new RunError('--base-commit 仅接受续跑时的完整 Git 提交 SHA。');
  }
  let scope = revalidate
    ? []
    : (values.scope ?? '').split(',').map(path => path.trim());
  if (values.mode === 'edit' && !revalidate && !validFileScope(scope)) {
    throw new RunError('限定修改需要 1–4 个有效、互不重复的仓库相对路径。');
  }
  if (
    values.mode === 'edit' &&
    !values.resume &&
    !values.repo &&
    !values['verify-command']?.trim()
  ) {
    throw new RunError('空仓限定修改需要 --verify-command。');
  }
  const input = revalidate
    ? scopedEditRevalidationCommand(values['resume-failed'].toLowerCase())
    : (await readFile(resolve(values.input), 'utf8')).trim();
  let content = input;
  if (values.mode === 'edit' && !values['natural-input'] && !revalidate) {
    const offline = values['npm-offline'] ? '--npm-offline ' : '';
    const continuation = values['resume-failed']
      ? `--resume-failed ${values['resume-failed']} `
      : '';
    content = `/delegate-edit ${offline}${continuation}${scope.join(',')} -- ${input}`;
  } else if (
    values.mode === 'analysis' &&
    parseBotDelegation(input)?.kind !== 'analysis'
  ) {
    content = `/delegate ${input}`;
  }
  if (
    !input ||
    content.length > 8000 ||
    ((values.mode === 'chat' || values['natural-input']) &&
      /^\s*(?:@coordinator\s+)?\//i.test(input))
  ) {
    throw new RunError(
      '需求文件须为非空文本，发送内容不得超过 8000 字符。对话模式只接受普通消息。',
    );
  }

  const outputRoot = resolve(values['output-dir']);
  if (!values.resume) await mkdir(outputRoot, {recursive: true, mode: 0o700});
  const runDir = await realpath(
    values.resume
      ? resolve(values.resume)
      : await mkdtemp(join(outputRoot, 'run-')),
  );
  const repo = join(runDir, 'repo');
  const dataDir = join(runDir, 'data');
  const sessionFile = join(runDir, 'run.json');
  let session;
  if (values.resume) {
    session = JSON.parse(await readFile(sessionFile, 'utf8'));
    if (
      session.modelLock !== BENCHMARK_MODEL_LOCK_VALUE ||
      !/^(?:session|v4s)-[a-z0-9-]+$/i.test(session.sessionId ?? '') ||
      typeof session.channelId !== 'string' ||
      (await realpath(repo)) !== repo ||
      (await realpath(dataDir)) !== dataDir
    ) {
      throw new RunError('指定目录缺少有效的基准运行信息。');
    }
  }
  if (values['model-timeout-seconds'] !== undefined)
    process.env[BENCHMARK_MODEL_SECONDS_ENV] = values['model-timeout-seconds'];
  if (values['verify-timeout-seconds'] !== undefined)
    process.env[BENCHMARK_VERIFY_SECONDS_ENV] =
      values['verify-timeout-seconds'];
  let modelBudget, verifyBudget;
  try {
    modelBudget = benchmarkTimeoutMs('model');
    verifyBudget = benchmarkTimeoutMs('verify');
  } catch {
    throw new RunError('模型预算须为 1–900 秒，验证预算须为 1–3600 秒的整数。');
  }
  const attemptId = randomUUID();
  const requestId = revalidate
    ? (values['request-id'] ?? attemptId)
    : undefined;
  const reportPath = join(runDir, `result-${attemptId}.json`);
  const evidencePath = join(runDir, `models-${attemptId}.jsonl`);
  const report = {
    mode: values.mode,
    modelBudgetMs: modelBudget,
    verifyBudgetMs: verifyBudget,
    language: 'zh-CN',
    modelLock: BENCHMARK_MODEL_LOCK_VALUE,
    startedAt: new Date().toISOString(),
    status: 'running',
    modelEvidence: `models-${attemptId}.jsonl`,
    ...(revalidate ? {revalidation: true, requestId} : {}),
    ...(values.mode === 'edit'
      ? {
          fileScope: scope,
          ...(values['natural-input'] ? {inputRoute: '原始自然语言'} : {}),
          retryWithOfflineNpm: values['npm-offline'] === true,
          previousThreadId: values['resume-failed'] ?? null,
        }
      : {}),
  };
  let runtime;
  let unexpectedModelAttempt = false;
  await writeJson(reportPath, report);
  process.stdout.write(`运行目录 ${runDir}\n结果文件 ${reportPath}\n`);
  try {
    if (!session && values.repo) {
      await git(runDir, [
        'clone',
        '--no-local',
        '--',
        resolve(values.repo),
        repo,
      ]);
    } else if (!session) {
      await mkdir(repo, {mode: 0o700});
      await git(repo, ['init', '-b', 'main']);
    }
    await requireOwnedRepo(repo);
    process.env[BENCHMARK_MODEL_LOCK_ENV] = BENCHMARK_MODEL_LOCK_VALUE;
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    if (revalidate) {
      runtime.master.gateway.invokeAgentModel = async () => {
        unexpectedModelAttempt = true;
        throw new RunError('原提案重验拒绝模型调用。');
      };
    }
    await runtime.start();
    const request = (path, body, method) =>
      requestBenchmarkJson(`${runtime.httpServer.apiBaseUrl}${path}`, {
        token: runtime.httpServer.sessionToken,
        method,
        body,
        signal: AbortSignal.timeout(
          (revalidate
            ? 0
            : modelBudget * (values.mode === 'analysis' ? 3 : 1)) +
            verifyBudget * (values['npm-offline'] || revalidate ? 3 : 1) +
            75_000,
        ),
      });

    if (!session) {
      session = readSession(
        await request('/api/v4/onboard-folder', {
          folderPath: repo,
          title: '隔离工程基准',
          mode: 'solo',
          language: 'zh-CN',
        }),
      );
      if (values['verify-command']) {
        const path = `/api/v4/sessions/${encodeURIComponent(session.sessionId)}/verification`;
        const current = await request(path);
        await request(
          path,
          {
            repositoryId: current.repositoryId,
            expectedRevision: current.revision,
            command: values['verify-command'],
          },
          'PATCH',
        );
      }
      await writeJson(sessionFile, {
        ...session,
        modelLock: BENCHMARK_MODEL_LOCK_VALUE,
      });
    }
    const sessionPath = `/api/v4/sessions/${encodeURIComponent(session.sessionId)}`;
    const detailBefore = await request(sessionPath);
    if ((await realpath(detailBefore.session.workspacePath)) !== repo)
      throw new RunError('产品会话与隔离仓库不匹配。');
    const bound = runtime.store.getRepository(
      runtime.store.v4.getSessionOrThrow(session.sessionId).repoId,
    );
    if (!bound || relative(repo, await realpath(bound.localPath))) {
      throw new RunError('会话与候选 Git 仓库不一致。');
    }
    if (
      values['verify-command'] &&
      bound.verifyCommand !== values['verify-command'].trim()
    ) {
      throw new RunError(
        '调用者指定的验证命令与已登记命令不一致，请创建新的隔离轮次。',
      );
    }
    if (values['base-commit']) {
      if (await git(repo, ['status', '--porcelain']))
        throw new RunError('隔离仓中有未提交的改动，无法切换基准。');
      await git(repo, ['checkout', '--detach', values['base-commit']]);
    }

    if (!revalidate)
      runtime.master.registerChiefBenchmarkSession(session.sessionId);
    report.verifyCommand = bound.verifyCommand;
    report.baseCommit = await git(repo, ['rev-parse', 'HEAD']);
    report.sessionId = session.sessionId;
    const original = revalidate
      ? runtime.store.v4.getScopedEditReceipt(
          values['resume-failed'].toLowerCase(),
        )
      : null;
    if (revalidate) {
      if (
        !original ||
        original.sessionId !== session.sessionId ||
        original.repoId !== bound.id ||
        original.baseCommit !== report.baseCommit ||
        original.verifyCommand !== bound.verifyCommand.trim() ||
        (original.verifyCommandRevision ?? 0) !==
          (bound.verifyCommandRevision ?? 0) ||
        !validFileScope(original.authorizedPaths) ||
        original.edits.some(edit => sha256Text(edit.content) !== edit.sha256)
      ) {
        throw new RunError(
          '失败收据的项目、基线、命令修订、文件范围或内容哈希不匹配。',
        );
      }
      scope = [...original.authorizedPaths];
      report.fileScope = scope;
    }
    const previousModelRow =
      values.mode === 'chat'
        ? runtime.store.db
            .prepare(
              'SELECT COALESCE(MAX(rowid),0) AS seq FROM session_model_receipts',
            )
            .get().seq
        : 0;
    const posted = await request(`${sessionPath}/collab/posts`, {
      channelId: session.channelId,
      content,
      language: 'zh-CN',
      requestId,
    });
    report.postId = posted.post.id;
    const priorPosts = new Set((detailBefore.posts ?? []).map(post => post.id));
    let reply = posted.detail.posts?.findLast(
      post =>
        !priorPosts.has(post.id) &&
        post.authorKind === 'agent' &&
        post.modelLabel === `pi · ${BENCHMARK_PI_MODEL}`,
    );
    if (values.mode === 'edit') {
      const listing = await request(
        `/api/v4/threads?sessionId=${encodeURIComponent(session.sessionId)}`,
      );
      const thread = listing.threads.find(
        item => item.sourcePostId === posted.post.id,
      );
      report.threadId = thread?.threadId ?? null;
      report.productStatus = thread?.status ?? 'missing';
      if (thread) {
        report.progress = (posted.detail.posts ?? [])
          .filter(
            post =>
              post.parentPostId === thread.rootPostId &&
              post.modelLabel === 'Bot Dispatch',
          )
          .map(post => post.content);
      } else {
        report.progress = (posted.detail.posts ?? [])
          .filter(
            post =>
              post.parentPostId === posted.post.id ||
              (!priorPosts.has(post.id) && post.modelLabel === 'Bot Dispatch'),
          )
          .map(post => post.content);
      }
      if (thread?.status !== 'done')
        throw new RunError('限定修改未通过产品验证。请查看保存的工作线程。');
      const verified = await git(repo, [
        'for-each-ref',
        '--format=%(refname:short) %(objectname)',
        `refs/heads/harnessless/${thread.threadId}*`,
      ]);
      const [branch, commit] = verified.split(' ');
      if (!branch || !/^[a-f0-9]{40,64}$/i.test(commit ?? ''))
        throw new RunError('产品未留下可验证的 Git 提交。');
      report.artifact = {
        branch,
        commit,
        files: (
          await git(repo, [
            '-c',
            'core.quotepath=false',
            'diff-tree',
            '--no-commit-id',
            '--name-only',
            '-r',
            '-z',
            commit,
          ])
        )
          .split('\0')
          .filter(Boolean),
      };
      if (
        !report.artifact.files.length ||
        report.artifact.files.some(file => !scope.includes(file))
      ) {
        throw new RunError('实际 Git 改动与要求核验的文件范围不符。');
      }
      if (revalidate) {
        const replay = runtime.store.v4.getScopedEditReceipt(thread.threadId);
        const review = await request(
          `${sessionPath}/swarm/threads/${encodeURIComponent(thread.threadId)}/candidate?commit=${commit}`,
        );
        if (
          !original ||
          !replay ||
          replay.previousThreadId !== original.threadId ||
          replay.baseCommit !== original.baseCommit ||
          replay.repoId !== original.repoId ||
          replay.sessionId !== original.sessionId ||
          replay.repositoryRoot !== original.repositoryRoot ||
          replay.gitCommonDirectory !== original.gitCommonDirectory ||
          replay.verifyCommand !== original.verifyCommand ||
          (replay.verifyCommandRevision ?? 0) !==
            (original.verifyCommandRevision ?? 0) ||
          JSON.stringify(replay.authorizedPaths) !==
            JSON.stringify(original.authorizedPaths) ||
          JSON.stringify(replay.edits) !== JSON.stringify(original.edits) ||
          review.parentSha !== original.baseCommit ||
          !review.verificationCurrent ||
          review.verificationCommand !== original.verifyCommand ||
          review.changedFiles.length !== original.edits.length ||
          review.changedFiles.some(
            file => !original.edits.some(edit => edit.path === file),
          ) ||
          report.baseCommit !== (await git(repo, ['rev-parse', 'HEAD']))
        ) {
          throw new RunError(
            '重验候选与原收据的基线、命令、范围或内容不一致。',
          );
        }
        report.verifyCommandRevision = replay.verifyCommandRevision ?? 0;
        report.verifiedReplay = true;
        reply = posted.detail.posts?.find(
          post =>
            post.parentPostId === thread.rootPostId &&
            post.authorKind === 'agent' &&
            post.modelLabel === 'Bot Dispatch' &&
            post.content?.includes(commit),
        );
      }
    }
    const calls = readBenchmarkModelEvidence();
    let expectedCalls = revalidate ? 0 : 1;
    if (values.mode === 'chat') {
      let verified;
      try {
        verified = verifyChiefReceipts(
          runtime.store.db,
          posted,
          calls,
          previousModelRow,
        );
      } catch {
        throw new RunError(
          '总管源帖、工具回执、最终回复与锁定模型调用未能逐项对应。',
        );
      }
      reply = verified.reply;
      report.chiefReceipts = verified.receipts;
      report.sourceModelCalls = verified.durableCalls;
      expectedCalls = verified.expectedCalls;
    }
    if (values.mode === 'analysis') {
      const listing = await request(
        `/api/v4/threads?sessionId=${encodeURIComponent(session.sessionId)}`,
      );
      const workers = listing.threads.filter(
        worker => worker.sourcePostId === posted.post.id,
      );
      report.workers = workers.map(worker => ({
        threadId: worker.threadId,
        role: worker.botId,
        status: worker.status,
        replyId:
          posted.detail.posts?.find(
            post =>
              post.parentPostId === worker.rootPostId &&
              post.authorId === worker.botId &&
              post.modelLabel === `pi · ${BENCHMARK_PI_MODEL}` &&
              post.content?.trim(),
          )?.id ?? null,
      }));
      if (
        workers.length < 2 ||
        workers.length > 3 ||
        new Set(workers.map(worker => worker.botId)).size !== workers.length ||
        report.workers.some(
          worker => worker.status !== 'done' || !worker.replyId,
        )
      ) {
        throw new RunError('Bot 未收到全部专业角色的可核验分析。');
      }
      if (
        (await git(repo, ['status', '--porcelain'])) ||
        (await git(repo, ['rev-parse', 'HEAD'])) !== report.baseCommit
      ) {
        throw new RunError('只读派工改变了候选仓库。');
      }
      reply = posted.detail.posts?.find(
        post =>
          post.parentPostId === posted.post.id &&
          post.authorId === 'agent-coordinator' &&
          post.modelLabel === `pi · ${BENCHMARK_PI_MODEL}` &&
          post.attachments.some(
            attachment => attachment.kind === 'bot_summary',
          ) &&
          post.content?.trim(),
      );
      expectedCalls += workers.length + 1;
    }
    if (
      !reply ||
      unexpectedModelAttempt ||
      calls.length !== expectedCalls ||
      calls.some(call => call.outcome !== 'ok')
    ) {
      report.productStatus ??= 'no-attested-reply';
      throw new RunError(
        revalidate
          ? '产品没有返回可验证的重验回执，或检测到模型调用。'
          : '产品回复与可验证的锁定模型调用未能逐项对应。',
      );
    }
    report.replyId = reply.id;
    if (values['export-reply']) {
      report.replyFile = `reply-${attemptId}.md`;
      await writeFile(join(runDir, report.replyFile), `${reply.content}\n`, {
        mode: 0o600,
      });
    }
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error =
      error instanceof RunError || error instanceof BenchmarkHttpError
        ? error.message
        : '产品基准运行失败。';
    if (error instanceof BenchmarkHttpError) {
      report.errorCategory = error.category;
      report.httpStatus = error.httpStatus;
    }
    throw error;
  } finally {
    try {
      await runtime?.stop();
    } finally {
      const calls = readBenchmarkModelEvidence();
      if (revalidate) report.unexpectedModelAttempt = unexpectedModelAttempt;
      await writeFile(
        evidencePath,
        calls.map(call => `${JSON.stringify(call)}\n`).join(''),
        {mode: 0o600},
      );
      report.endedAt = new Date().toISOString();
      await writeJson(reportPath, report);
    }
  }
  process.stdout.write('基准运行通过。\n');
}
