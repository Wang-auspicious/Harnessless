import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  BENCHMARK_MODEL_LOCK_VALUE,
  readBenchmarkModelEvidence,
} from '../../src/main/providers/benchmark-model-lock.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {scopedEditRevalidationCommand} from '../../src/shared/bot-chat.ts';
import type {BotCandidateReviewPage} from '../../src/shared/swarm-types.ts';
import type {
  UnifiedThreadListing,
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('saved scoped proposal revalidation uses the exact bytes and original gate without a model', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-revalidate-'));
  const repository = join(root, 'repo');
  const dataDir = join(root, 'data');
  const available = join(root, 'verification-ready.txt');
  const gateRuns = join(root, 'gate-calls.txt');
  const content = 'export const value = "已核实";\n';
  const initial = 'export const value = "基线";\n';
  mkdirSync(repository);
  writeFileSync(join(repository, 'value.mjs'), initial);
  writeFileSync(join(repository, 'notes.txt'), '授权但提案没有改写\n');
  writeFileSync(
    join(repository, 'package.json'),
    JSON.stringify({scripts: {test: 'node verify.mjs'}}),
  );
  writeFileSync(
    join(repository, 'verify.mjs'),
    [
      'import assert from "node:assert/strict";',
      'import {appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync} from "node:fs";',
      'appendFileSync(' +
        JSON.stringify(gateRuns) +
        ', process.cwd() + "\\n");',
      'assert.ok(existsSync(' +
        JSON.stringify(available) +
        '), "临时验收依赖未就绪");',
      'assert.deepEqual(readFileSync("value.mjs"), Buffer.from(' +
        JSON.stringify(content) +
        ', "utf8"));',
      'mkdirSync("build");',
      'writeFileSync("build/result.txt", "built", {flag: "wx"});',
      'assert.equal(readFileSync("build/result.txt", "utf8"), "built");',
      'unlinkSync("build/result.txt");',
      'rmdirSync("build");',
    ].join('\n'),
  );
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: repository,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  const reportRuns = () => readFileSync(gateRuns, 'utf8').trim().split(/\r?\n/);
  let modelProposals = 0;
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const request = async <T>(path: string, input?: object): Promise<T> => {
    const response = await fetch(runtime.httpServer.apiBaseUrl + path, {
      method: input ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
        'Content-Type': 'application/json',
      },
      body: input && JSON.stringify(input),
    });
    const result: unknown = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result as T;
  };
  try {
    await runtime.start();
    runtime.master.gateway.invokeAgentModel = async () => {
      modelProposals++;
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: JSON.stringify([{path: 'value.mjs', content}]),
      };
    };
    const {session, channels} = await request<V4SessionDetail>(
      '/api/v4/onboard-folder',
      {
        folderPath: repository,
        title: '原样重验',
        language: 'zh-CN',
      },
    );
    git('config', 'core.autocrlf', 'false');
    const path = '/api/v4/sessions/' + session.id;
    const run = (content: string, requestId: string) =>
      request<{post: CollabPostRecord}>(path + '/collab/posts', {
        content,
        requestId,
        channelId: channels?.[0]?.id,
        language: 'zh-CN',
      });
    const threadOf = async (postId: string) =>
      (
        await request<UnifiedThreadListing>(
          `/api/v4/threads?sessionId=${encodeURIComponent(session.id)}`,
        )
      ).threads.find(thread => thread.sourcePostId === postId);
    const first = await run(
      '/delegate-edit value.mjs,notes.txt -- 更新结果',
      'original-proposal-01',
    );
    const failed = await threadOf(first.post.id);
    assert.equal(failed?.status, 'failed');
    assert.match(failed.lastSummary, /临时验收依赖未就绪/);
    const original = runtime.store.v4.getScopedEditReceipt(failed.threadId);
    assert.ok(original);
    assert.equal(original.edits[0]?.content, content);
    const base = git('rev-parse', 'HEAD');
    const originalReceipt = JSON.stringify(original);
    assert.equal(reportRuns().length, 1);
    assert.equal(modelProposals, 1);
    await runtime.stop();

    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    runtime.master.gateway.invokeAgentModel = async () => {
      modelProposals++;
      throw new Error('a pure revalidation must never request a model');
    };
    const command = scopedEditRevalidationCommand(failed.threadId);
    const second = await run(command, 'revalidate-failure-01');
    const retriedFailure = await threadOf(second.post.id);
    assert.equal(retriedFailure?.status, 'failed');
    assert.match(retriedFailure.lastSummary, /临时验收依赖未就绪/);
    assert.equal(reportRuns().length, 2);
    assert.equal(
      runtime.store.v4.getScopedEditArtifact(retriedFailure.threadId),
      undefined,
    );
    assert.equal(
      runtime.store.v4.getScopedEditReceipt(retriedFailure.threadId)
        ?.previousThreadId,
      failed.threadId,
    );
    assert.equal(
      JSON.stringify(runtime.store.v4.getScopedEditReceipt(failed.threadId)),
      originalReceipt,
    );
    assert.equal(modelProposals, 1);

    writeFileSync(available, 'ready');
    git('config', 'core.autocrlf', 'true');
    const dirty = '用户未提交的内容\n';
    writeFileSync(join(repository, 'value.mjs'), dirty);
    const [left, right] = await Promise.all([
      run(command, 'revalidate-success-01'),
      run(command, 'revalidate-success-01'),
    ]);
    assert.equal(left.post.id, right.post.id);
    const done = await threadOf(left.post.id);
    assert.equal(done?.status, 'done', done?.lastSummary ?? 'no thread');
    assert.deepEqual(done.fileScope, ['value.mjs', 'notes.txt']);
    assert.equal(reportRuns().length, 3);
    assert.equal(new Set(reportRuns()).size, 3);
    assert.ok(reportRuns().every(location => location !== repository));
    assert.equal(modelProposals, 1);
    assert.equal(readBenchmarkModelEvidence().length, 0);
    const replay = runtime.store.v4.getScopedEditReceipt(done.threadId);
    assert.deepEqual(replay?.edits, original.edits);
    assert.equal(replay?.verifyCommandRevision, original.verifyCommandRevision);
    const review = await request<BotCandidateReviewPage>(
      path + '/swarm/threads/' + done.threadId + '/candidate',
    );
    assert.deepEqual(review.changedFiles, ['value.mjs']);
    assert.equal(review.parentSha, base);
    assert.equal(review.verificationCommand, original.verifyCommand);
    assert.equal(review.verificationCurrent, true);
    assert.equal(git('show', review.commitSha + ':value.mjs'), content.trim());
    assert.equal(git('rev-parse', 'HEAD'), base);
    assert.equal(readFileSync(join(repository, 'value.mjs'), 'utf8'), dirty);
    assert.equal(existsSync(join(repository, 'build')), false);
    assert.equal(
      JSON.stringify(runtime.store.v4.getScopedEditReceipt(failed.threadId)),
      originalReceipt,
    );

    const crossRepository = join(root, 'other');
    mkdirSync(crossRepository);
    const other = await request<V4SessionDetail>('/api/v4/onboard-folder', {
      folderPath: crossRepository,
      title: '其他工程',
      language: 'zh-CN',
    });
    const otherPath = '/api/v4/sessions/' + other.session.id;
    await request(otherPath + '/collab/posts', {
      content: command,
      requestId: 'wrong-project-01',
    });
    assert.equal(
      (
        await request<UnifiedThreadListing>(
          `/api/v4/threads?sessionId=${encodeURIComponent(other.session.id)}`,
        )
      ).threads.length,
      0,
    );
    assert.equal(reportRuns().length, 3);
    assert.equal(modelProposals, 1);
    const channelId = channels?.[0]?.id;
    assert.ok(channelId);
    await runtime.stop();
    writeFileSync(
      join(root, 'run.json'),
      JSON.stringify({
        sessionId: session.id,
        channelId,
        modelLock: BENCHMARK_MODEL_LOCK_VALUE,
      }),
    );
    const cli = () =>
      execFileSync(
        process.execPath,
        [
          'scripts/benchmark-product.mjs',
          '--mode',
          'edit',
          '--resume',
          root,
          '--resume-failed',
          failed.threadId,
          '--revalidate-only',
          '--request-id',
          'cli-revalidate-01',
        ],
        {encoding: 'utf8', windowsHide: true},
      );
    const firstCli = cli();
    assert.match(firstCli, /基准运行通过/);
    assert.equal(reportRuns().length, 4);
    const repeatedCli = cli();
    assert.match(repeatedCli, /基准运行通过/);
    assert.equal(reportRuns().length, 4);
    assert.ok(reportRuns().every(directory => !existsSync(directory)));
    const reports = readdirSync(root)
      .filter(file => file.startsWith('result-'))
      .map(file => JSON.parse(readFileSync(join(root, file), 'utf8')));
    assert.equal(reports.length, 2);
    for (const report of reports) {
      assert.equal(report.status, 'passed');
      assert.equal(report.verifiedReplay, true);
      assert.equal(report.unexpectedModelAttempt, false);
      assert.equal(readFileSync(join(root, report.modelEvidence), 'utf8'), '');
    }
    assert.equal(reports[0].artifact.commit, reports[1].artifact.commit);
    assert.equal(readFileSync(join(repository, 'value.mjs'), 'utf8'), dirty);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
