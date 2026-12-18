import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  stalledWorker,
  needsContextCompression,
  verifyCandidateSignature,
  type SignedCandidateVerdict,
} from '../../src/main/daemon/runtime-watchdog.ts';
import type {
  UnifiedThreadListing,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';
import {
  BENCHMARK_MODEL_LOCK_VALUE,
  BENCHMARK_PI_MODEL,
} from '../../src/main/providers/benchmark-model-lock.ts';

test('worker recovery shares fingerprint and checkpoint watermarks', () => {
  assert.equal(stalledWorker(2, 0.1, false), 'repeated_error_fingerprint');
  assert.equal(stalledWorker(1, 0.76, true), 'compacted_stall');
  assert.equal(stalledWorker(1, 0.75, true), null);
  assert.equal(needsContextCompression(0.71), true);
  assert.equal(needsContextCompression(0.36, true), true);
  assert.equal(needsContextCompression(0.35, true), false);
});

test(
  'product rejects a removed assertion, suppression, config weakening, unauthorized path and missing independent review receipts',
  {timeout: 180000},
  async t => {
    const root = mkdtempSync(join(tmpdir(), 'runtime-watchdog-'));
    const dataDir = join(root, 'data'),
      folder = join(root, 'project');
    mkdirSync(folder);
    const original =
      'import assert from "node:assert/strict";\nassert.equal(1+1,2);\n';
    writeFileSync(join(folder, 'rule.test.mjs'), original);
    writeFileSync(join(folder, 'index.ts'), 'export const flag = 1;\n');
    writeFileSync(
      join(folder, 'tsconfig.json'),
      '{"compilerOptions":{"strict":true}}',
    );
    writeFileSync(join(folder, 'review.md'), 'baseline\n');
    writeFileSync(
      join(folder, 'verify.mjs'),
      'console.log("original-gate-ran");',
    );
    writeFileSync(
      join(folder, 'package.json'),
      '{"scripts":{"test":"node verify.mjs"}}',
    );
    for (const args of [
      ['init', '-b', 'main'],
      ['add', '.'],
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-m',
        'baseline',
      ],
    ])
      execFileSync('git', args, {cwd: folder, windowsHide: true});
    const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    const saved = process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK;
    const api = async (path: string, body: unknown = undefined) => {
      const response = await fetch(
        runtime.httpServer.apiBaseUrl + '/api/v4/' + path,
        {
          method: body ? 'POST' : 'GET',
          headers: {
            Authorization: 'Bearer ' + runtime.httpServer.sessionToken,
            'Content-Type': 'application/json',
          },
          body: body ? JSON.stringify(body) : undefined,
        },
      );
      return {status: response.status, body: await response.json()};
    };
    try {
      process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = BENCHMARK_MODEL_LOCK_VALUE;
      await runtime.start();
      const onboarded = await api('onboard-folder', {
        folderPath: folder,
        title: '独立验收',
        language: 'zh-CN',
      });
      assert.equal(onboarded.status, 201);
      const {session} = onboarded.body as V4SessionDetail;
      await runtime.master.saveProjectVerification(session.id, {
        repositoryId: session.repoId,
        expectedRevision:
          runtime.store.getRepository(session.repoId)?.verifyCommandRevision ??
          0,
        command: 'npm test',
      });
      runtime.master.registerChiefBenchmarkSession(session.id);
      const uri = 'sessions/' + session.id;
      let proposal: {path: string; content: string}[] = [];
      // A controlled proposal producer. No external reviewer is invoked or credited by this test.
      t.mock.method(runtime.master.gateway, 'invokeAgentModel', async () => ({
        mode: 'live-cli',
        modelLabel: '显示为不相关的品牌',
        attestedModel: BENCHMARK_PI_MODEL,
        providerName: 'fixture',
        text: JSON.stringify(proposal),
      }));
      const submit = async (
        authorized: string,
        file: string,
        content: string,
      ) => {
        proposal = [{path: file, content}];
        const result = await api(uri + '/collab/posts', {
          content: '/delegate-edit ' + authorized + ' -- 核查 ' + file,
          language: 'zh-CN',
        });
        assert.equal(result.status, 201, JSON.stringify(result.body));
        const listing = await api(
          'threads?sessionId=' + encodeURIComponent(session.id),
        );
        assert.equal(listing.status, 200, JSON.stringify(listing.body));
        const listingResult = listing.body as UnifiedThreadListing;
        const thread = listingResult.threads.find(
          w => w.sourcePostId === (result.body as {post: {id: string}}).post.id,
        );
        assert.ok(thread);
        return thread;
      };
      const failures: unknown[] = [];
      for (const [allowed, file, content, reason] of [
        [
          'rule.test.mjs',
          'rule.test.mjs',
          original.replace('assert.equal(1+1,2);', ''),
          /assertion/i,
        ],
        [
          'index.ts',
          'index.ts',
          '// @ts-ignore\nexport const flag = 1;\n',
          /@ts-ignore/,
        ],
        [
          'tsconfig.json',
          'tsconfig.json',
          '{"compilerOptions":{"strict":false}}',
          /config/i,
        ],
        ['index.ts', 'review.md', 'outside\n', /授权|scope|范围|路径/],
      ] as const) {
        const failed = await submit(allowed, file, content);
        assert.equal(failed.status, 'failed', JSON.stringify(failed));
        assert.match(failed.lastSummary, reason);
        failures.push({
          sourcePostId: failed.sourcePostId,
          threadId: failed.threadId,
          authorized: allowed,
          requested: file,
          status: failed.status,
          reason: failed.lastSummary,
        });
        assert.equal(
          runtime.store.v4.getScopedEditArtifact(failed.threadId),
          undefined,
        );
      }
      assert.equal(
        readFileSync(join(folder, 'rule.test.mjs'), 'utf8'),
        original,
      );
      const candidate = await submit(
        'review.md',
        'review.md',
        '按真实工单更新\n',
      );
      assert.equal(candidate.status, 'done', candidate.lastSummary);
      const artifact = runtime.store.v4.getScopedEditArtifact(
        candidate.threadId,
      )!;
      assert.equal(artifact.builderAttestedModel, BENCHMARK_PI_MODEL);
      runtime.master.botWorkspaces.update('independent-critic', {
        name: '另一家公司的审校',
        vendorBrand: 'openai',
        primaryCli: 'pi',
        model: BENCHMARK_PI_MODEL,
      });
      const certification =
        uri + '/swarm/threads/' + candidate.threadId + '/candidate/certify';
      assert.equal(
        (
          await api(certification, {
            commit: artifact.commitSha,
            reviewerVendor: 'openai',
            approved: true,
          })
        ).status,
        400,
      );
      const response = await api(certification, {commit: artifact.commitSha});
      assert.equal(response.status, 422, JSON.stringify(response.body));
      const receipt = response.body as SignedCandidateVerdict;
      assert.equal(receipt.payload.certified, false);
      assert.deepEqual(receipt.payload.builders, ['deepseek']);
      assert.deepEqual(receipt.payload.reviewerVendors, []);
      assert.deepEqual(receipt.payload.reviews, []);
      assert.ok(receipt.payload.blockers.some(b => b.includes('执行会话')));
      assert.ok(
        !receipt.payload.measurements.some(
          m => m.kind === 'independent-review',
        ),
      );
      assert.ok(receipt.payload.blockers.some(b => b.includes('独立审校')));
      assert.equal(receipt.payload.candidate.commitSha, artifact.commitSha);
      assert.equal(
        receipt.payload.candidate.command,
        artifact.verification.command,
      );
      assert.ok(
        receipt.payload.measurements.some(
          m =>
            m.kind === 'repository' &&
            m.status === 'passed' &&
            m.detail.includes('original-gate-ran'),
        ),
      );
      assert.ok(verifyCandidateSignature(receipt, receipt.publicKey));
      assert.equal(
        verifyCandidateSignature(
          {...receipt, payload: {...receipt.payload, certified: true}},
          receipt.publicKey,
        ),
        false,
      );
      assert.equal(
        (
          await api(certification, {
            commit: receipt.payload.candidate.baseCommit,
          })
        ).status,
        409,
      );
      if (process.env.HARNESSLESS_WATCHDOG_EVIDENCE) {
        const output = process.env.HARNESSLESS_WATCHDOG_EVIDENCE;
        mkdirSync(output, {recursive: true});
        writeFileSync(
          join(output, '候选拒绝与原始签名.json'),
          JSON.stringify(
            {
              fixture:
                'Controlled proposal producer, no independent vendor invoked',
              failures,
              httpStatus: response.status,
              candidate: receipt,
            },
            null,
            2,
          ) + '\n',
        );
      }
    } finally {
      if (saved === undefined)
        delete process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK;
      else process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = saved;
      await runtime.stop();
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 12,
        retryDelay: 100,
      });
    }
  },
);
