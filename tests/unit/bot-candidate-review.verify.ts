import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {BotCandidateReviewPage} from '../../src/shared/swarm-types.ts';
import type {
  UnifiedThreadListing,
  CollabPostRecord,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

test('Bot candidate pages expose pinned verified Git changes in exactly their source project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'forge-bot-candidate-review-'));
  const dataDir = join(root, 'data');
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const original = 'export const result = 0;\n';
  const long =
    'export const result = 42;\n' + '// 📝 实际评审证据\n'.repeat(3000);
  const runGit = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
  const call = (path: string, input?: object) =>
    fetch(runtime.httpServer.apiBaseUrl + path, {
      method: input ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: input && JSON.stringify(input),
    });
  const request = async <T>(path: string, input?: object): Promise<T> => {
    const res = await call(path, input);
    const body: unknown = await res.json();
    assert.ok(res.ok, JSON.stringify(body));
    return body as T;
  };
  try {
    await runtime.start();
    runtime.master.gateway.invokeAgentModel = async input => {
      const east = input.userPrompt.includes('Eastern proposal');
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: JSON.stringify([
          {
            path: 'minutes.mjs',
            content: east
              ? long
              : 'export const result = 42;\n// west candidate\n',
          },
          {
            path: 'notes.mjs',
            content: east
              ? 'export const note = "east";\n'
              : 'export const note = "west";\n',
          },
        ]),
      };
    };
    const project = async (direction: string) => {
      const folder = join(root, direction, 'Desk');
      mkdirSync(folder, {recursive: true});
      writeFileSync(join(folder, 'minutes.mjs'), original);
      writeFileSync(
        join(folder, 'notes.mjs'),
        'export const note = "initial";\n',
      );
      writeFileSync(
        join(folder, 'outside.mjs'),
        'export const untouched = true;\n',
      );
      writeFileSync(
        join(folder, 'package.json'),
        '{"scripts":{"test":"node verify.mjs"}}',
      );
      writeFileSync(
        join(folder, 'verify.mjs'),
        'import assert from "node:assert/strict"; import {result} from "./minutes.mjs"; assert.equal(result, 42);\n',
      );
      const {session} = await request<V4SessionDetail>(
        '/api/v4/onboard-folder',
        {
          folderPath: folder,
          title: 'Same candidate title',
          language: 'en',
        },
      );
      runGit(folder, 'config', 'core.autocrlf', 'false');
      return {folder, prefix: `/api/v4/sessions/${session.id}`, session};
    };
    const east = await project('east');
    const west = await project('west');
    const execute = async (target: typeof east, label: string) => {
      const {post} = await request<{post: CollabPostRecord}>(
        `${target.prefix}/collab/posts`,
        {
          content: `/delegate-edit minutes.mjs,notes.mjs -- ${label}`,
          language: 'en',
        },
      );
      const {threads} = await request<UnifiedThreadListing>(
        `/api/v4/threads?sessionId=${encodeURIComponent(target.session.id)}`,
      );
      const thread = threads.find(
        candidate => candidate.sourcePostId === post.id,
      );
      assert.equal(thread?.status, 'done', thread?.lastSummary ?? '');
      assert.equal(thread.scopedCandidateAvailable, true);
      return {
        thread,
        post,
        candidate: `${target.prefix}/swarm/threads/${thread.threadId}/candidate`,
      };
    };
    const e = await execute(east, 'Eastern proposal');
    const w = await execute(west, 'Western proposal');
    const u = await request<BotCandidateReviewPage>(
      `${e.candidate}?file=minutes.mjs`,
    );
    const other = await request<BotCandidateReviewPage>(w.candidate);
    assert.equal(u.sourcePostId, e.post.id);
    assert.notEqual(u.commitSha, other.commitSha);
    assert.equal(u.parentSha, runGit(east.folder, 'rev-parse', 'HEAD').trim());
    assert.equal(u.worktreeState, 'at_base');
    assert.equal(u.verificationCommand, 'npm test');
    assert.equal(u.verificationCurrent, true);
    assert.deepEqual(u.changedFiles, ['minutes.mjs', 'notes.mjs']);
    assert.equal(u.offset, 0);
    assert.notEqual(u.nextOffset, null);
    let current = u;
    let complete = u.patch;
    while (current.nextOffset !== null) {
      assert.ok(current.patch.length <= 24_000);
      current = await request<BotCandidateReviewPage>(
        `${e.candidate}?file=minutes.mjs&commit=${u.commitSha}&offset=${current.nextOffset}`,
      );
      assert.equal(current.commitSha, u.commitSha);
      complete += current.patch;
    }
    assert.equal(
      complete,
      runGit(
        east.folder,
        '--literal-pathspecs',
        '-c',
        'color.ui=false',
        'show',
        '--format=',
        '--no-ext-diff',
        '--no-textconv',
        u.commitSha,
        '--',
        'minutes.mjs',
      ),
    );
    assert.equal(complete.length, u.totalLength);
    assert.equal(
      readFileSync(join(east.folder, 'minutes.mjs'), 'utf8'),
      original,
    );
    const second = await request<BotCandidateReviewPage>(
      `${e.candidate}?file=notes.mjs&commit=${u.commitSha}`,
    );
    assert.match(second.patch, /\+export const note = "east"/);
    assert.doesNotMatch(second.patch, /west/);
    assert.equal(
      (
        await call(
          `${west.prefix}/swarm/threads/${e.thread.threadId}/candidate`,
        )
      ).status,
      404,
    );
    assert.equal((await call(`${e.candidate}?file=outside.mjs`)).status, 404);
    assert.equal(
      (await call(`${e.candidate}?file=../outside.mjs`)).status,
      404,
    );
    assert.equal(
      (await call(`${e.candidate}?commit=${other.commitSha}`)).status,
      409,
    );
    assert.equal((await call(`${e.candidate}?offset=-5`)).status, 400);
    assert.equal(
      (
        await call(
          `${e.candidate}?offset=${u.totalLength + 1}&file=minutes.mjs`,
        )
      ).status,
      400,
    );

    // Historic source: the original program wrote a receipt and its deterministic branch,
    // but had no dedicated artifact record. The human-facing text is irrelevant.
    const completeReceipt = runtime.store.v4.getScopedEditArtifact(
      w.thread.threadId,
    );
    assert.ok(completeReceipt);
    runtime.store.db
      .prepare(
        'UPDATE v4_scoped_edit_receipts SET artifact_json = NULL WHERE thread_id = ?',
      )
      .run(w.thread.threadId);
    runtime.store.db
      .prepare('UPDATE chief_threads SET last_summary = ? WHERE id = ?')
      .run(
        `Verified commit ${u.commitSha} falsely quoted in the timeline`,
        w.thread.threadId,
      );
    const legacy = await request<BotCandidateReviewPage>(w.candidate);
    assert.equal(legacy.commitSha, other.commitSha);
    assert.match(legacy.patch, /west candidate/);
    runGit(
      west.folder,
      'update-ref',
      `refs/heads/${legacy.branch}`,
      legacy.parentSha,
    );
    assert.equal((await call(w.candidate)).status, 404);
    runGit(
      west.folder,
      'update-ref',
      `refs/heads/${legacy.branch}`,
      legacy.commitSha,
    );
    runtime.store.db
      .prepare('DELETE FROM v4_scoped_edit_receipts WHERE thread_id = ?')
      .run(w.thread.threadId);
    assert.equal((await call(w.candidate)).status, 404);

    // New records are anchored to their stored commit, even if a branch moves.
    runGit(east.folder, 'update-ref', `refs/heads/${u.branch}`, u.parentSha);
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    await runtime.start();
    const persisted = await request<BotCandidateReviewPage>(
      `${e.candidate}?file=minutes.mjs`,
    );
    assert.equal(persisted.commitSha, u.commitSha);
    assert.equal(persisted.patch, u.patch);
    assert.equal(persisted.sourcePostId, e.post.id);
    const input = runtime.store.getRepository(east.session.repoId);
    assert.ok(input);
    runtime.store.updateRepositoryVerification(
      input.id,
      input.verifyCommandRevision ?? 0,
      'node --version',
    );
    assert.equal(
      (await request<BotCandidateReviewPage>(e.candidate)).verificationCurrent,
      false,
    );
    assert.equal(
      readFileSync(join(east.folder, 'minutes.mjs'), 'utf8'),
      original,
    );
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
