import process from 'node:process';
import console from 'node:console';
import {fileURLToPath, URL} from 'node:url';
import {productSourceDigest} from '../benchmark-source.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve, join, relative, isAbsolute} from 'node:path';
import {parseArgs} from 'node:util';
import {makeContract, newGuestBridge, sha, MODEL} from './guest-bridge.mjs';

const {values: v} = parseArgs({
  options: {
    run: {type: 'boolean', default: false},
    arm: {type: 'string'},
    target: {type: 'string'},
    slot: {type: 'string'},
    'guest-home': {type: 'string'},
    budget: {type: 'string'},
    out: {type: 'string'},
    'service-url': {type: 'string'},
    'expect-contract': {type: 'string'},
  },
});
if (
  !['A1', 'A2'].includes(v.arm) ||
  !v['guest-home'] ||
  !v.budget ||
  !v.target ||
  !v.slot ||
  !/^[a-z][a-z0-9-]{0,47}$/.test(v.slot)
)
  throw Error(
    'Required: --arm A1|A2 --target <public alias> --slot <fresh slot> --guest-home <guest controller directory> --budget <JSON>',
  );
const guestHome = resolve(v['guest-home']),
  publicDir = resolve(guestHome, '../a0-preflight/public', v.target);
const contract = makeContract(
  guestHome,
  v.target,
  resolve(v.budget),
  v['service-url'],
);
const digest = sha(JSON.stringify(contract));
if (v['expect-contract'] && v['expect-contract'] !== digest)
  throw Error(
    'Contract mismatch: refusing to compare different prompts, public files, policy or gate',
  );
if (!v.run) {
  console.log(
    JSON.stringify(
      {
        mode: 'plan-only',
        contractDigest: digest,
        contract,
        requiresFreshExclusiveSlot: true,
        support:
          contract.gate.kind === 'public-browser'
            ? '隔离静态资源 · 公开浏览器验收'
            : '隔离进程公开验收',
        liveValidation:
          'This command does not reserve a slot, start the application or call a model.',
      },
      null,
      2,
    ),
  );
} else {
  if (!v.out || !v['expect-contract'])
    throw Error(
      'Execution requires --out <new directory> and --expect-contract <plan digest>.',
    );
  const out = resolve(v.out);
  if (existsSync(out))
    throw Error(
      'Output directory already exists; each arm requires a fresh SQLite database and control repository.',
    );
  const safe = (root, child) => {
    const r = relative(root, child);
    return (
      !r ||
      (!isAbsolute(r) &&
        r !== '..' &&
        !r.startsWith('..\\') &&
        !r.startsWith('../'))
    );
  };
  if (safe(guestHome, out) || safe(publicDir, out))
    throw Error('Use a separate product output directory.');
  mkdirSync(out, {recursive: false});
  const persist = (name, value) =>
    writeFileSync(join(out, name), JSON.stringify(value, null, 2) + '\n', {
      mode: 0o600,
    });
  persist('contract.json', {
    contractDigest: digest,
    contract,
    arm: v.arm,
    slot: v.slot,
    productSourceSha256: await productSourceDigest(
      fileURLToPath(new URL('../../', import.meta.url)),
    ),
    adapterDesignBase: readFileSync(
      new URL('./BASE_TREE', import.meta.url),
      'utf8',
    ).trim(),
  });
  process.env.HARNESSLESS_BENCHMARK_MODEL_LOCK = 'pi@' + MODEL;
  const {ForgeRuntime} = await import('../../src/main/daemon/runtime.ts');
  const {createChiefThreadHandlers} =
    await import('../../src/main/bots/chief-thread-tools.ts');
  const {readBenchmarkModelEvidence} =
    await import('../../src/main/providers/benchmark-model-lock.ts');
  const bridge = newGuestBridge({
    guestHome,
    slot: v.slot,
    out,
    arm: v.arm,
    contract,
  });
  let runtime,
    summary = {
      arm: v.arm,
      target: contract.target,
      slot: v.slot,
      contractDigest: digest,
      status: 'incomplete',
      setupStartedAt: Date.now(),
    };
  try {
    summary.initial = await bridge.prepare();
    runtime = new ForgeRuntime({
      dataDir: join(out, 'data'),
      seedDemoOnEmpty: false,
      guestBackend: bridge,
    });
    await runtime.start();
    const project = await runtime.master.onboardFolder({
      folderPath: bridge.control,
      title: contract.target,
      mode: 'solo',
      executionMode: 'live',
      language: 'zh-CN',
    });
    runtime.master.registerChiefBenchmarkSession(project.session.id);
    bridge.bindRepo(project.session.repoId);
    const raw = readFileSync(join(publicDir, '01_INITIAL_INTENT.md'), 'utf8');
    assert.equal(sha(raw), contract.publicFiles['01_INITIAL_INTENT.md']);
    // The exact same public request is retained in each arm. No hidden answer card or reference repository is loaded.
    const intent = raw.trim();
    assert.equal(sha(intent), contract.submittedIntentSha256);
    let sourceSessionId, sourcePostId;
    if (v.arm === 'A1') {
      await runtime.master.chiefHeartbeat.stop();
      bridge.startBudget();
      const post = runtime.master.collab.acceptSingleWorkerBenchmarkIntent(
        project.session.id,
        intent,
      );
      sourceSessionId = project.session.id;
      sourcePostId = post.id;
      const context = {
        store: runtime.store,
        master: runtime.master,
        runner: runtime.runner,
        worktrees: runtime.worktrees,
        dataDir: runtime.dataDir,
        getPtyHub: runtime.master.getChiefPtyHub,
        invocationSource: {
          sourceSessionId,
          sourcePostId,
          channelId: post.channelId,
          readOnly: false,
          authorizedRepoIds: [project.session.repoId],
          language: 'zh-CN',
        },
      };
      const actions = createChiefThreadHandlers(context);
      const thread = await actions.thread_spawn({
        repoId: project.session.repoId,
        title: contract.target,
        goal: intent,
        mode: 'single_worker',
      });
      const worker = await actions.thread_steer({
        threadId: thread.id,
        action: 'continue',
        instruction:
          'Implement the submitted public request and run the public acceptance check.',
      });
      summary.a1 = {
        threadId: thread.id,
        decisionId: worker.decisionId,
        blocked: worker.blocked ?? false,
      };
    } else {
      const {requestBenchmarkJson} = await import('../benchmark-http.ts');
      const post = (path, payload) =>
        requestBenchmarkJson(runtime.httpServer.apiBaseUrl + path, {
          token: runtime.httpServer.sessionToken,
          body: payload,
          signal: globalThis.AbortSignal.timeout(bridge.profile.remainingMs()),
        });
      const inbox = await post('/api/v4/bot/inbox', {});
      sourceSessionId = inbox.session.id;
      bridge.startBudget();
      const posted = await post(
        '/api/v4/sessions/' +
          encodeURIComponent(sourceSessionId) +
          '/collab/posts',
        {requestId: randomUUID(), content: intent, language: 'zh-CN'},
      );
      sourcePostId = posted.post?.id;
      if (!sourcePostId) throw Error('Missing accepted Chief source post.');
    }
    const db = runtime.store.db;
    assert.equal(
      db
        .prepare(
          "SELECT content FROM v4_collab_posts WHERE session_id=? AND id=? AND author_kind='human'",
        )
        .get(sourceSessionId, sourcePostId)?.content,
      intent,
      'Stored human intent diverged from public contract',
    );
    const rows = db
      .prepare(
        'SELECT t.id AS threadId,t.source_post_id,e.id,e.kind,e.data_json FROM chief_threads t JOIN chief_thread_events e ON e.thread_id=t.id WHERE t.source_post_id=? ORDER BY e.id',
      )
      .all(sourcePostId);
    const journal = rows.map(({data_json, ...r}) => ({
      ...r,
      data: JSON.parse(data_json),
    }));
    persist('product-events.json', journal);
    const end = journal
      .filter(
        e => e.kind === 'worker-end' && e.data.backend === 'isolated-guest',
      )
      .at(-1);
    const gate = journal
      .filter(
        e =>
          e.kind === 'gate' &&
          e.data.backend === 'isolated-guest' &&
          e.data.passed,
      )
      .at(-1);
    const final = bridge.current();
    const checkpoint = journal.find(
      e =>
        e.kind === 'checkpoint' &&
        e.data.commitSha === final.commit &&
        e.data.nodeId !== 'base',
    );
    const chiefCalls = db
      .prepare('SELECT name,state FROM v4_chief_tool_calls WHERE post_id=?')
      .all(sourcePostId);
    assert.ok(
      end && gate && checkpoint,
      'The real product did not produce a worker-end, passed guest gate and matching Twin checkpoint',
    );
    assert.equal(gate.data.exitCode, 0);
    assert.equal(gate.data.treeSha, final.tree);
    assert.equal(end.data.model, MODEL);
    assert.notEqual(final.tree, summary.initial.tree);
    const observed = readFileSync(join(out, 'guest-tools.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(r => JSON.parse(r));
    assert.ok(
      observed.some(
        r =>
          r.event === 'registry' &&
          r.slot === v.slot &&
          r.active.join(',') === 'bash,edit,read,write',
      ),
      'Guest-only registry was not attested',
    );
    assert.ok(
      observed.some(r => r.event === 'end' && r.ok),
      'No successful guest tool execution was observed',
    );
    if (
      readBenchmarkModelEvidence().some(
        e =>
          e.outcome === 'model-mismatch' ||
          e.actualModels?.some(m => m !== MODEL),
      )
    )
      throw Error('Unexpected model in run evidence');
    if (v.arm === 'A2' && !chiefCalls.some(c => c.name === 'thread_spawn'))
      throw Error('No actual Chief thread dispatch on the source post');
    if (v.arm === 'A1' && chiefCalls.length)
      throw Error('A1 unexpectedly invoked Chief tools');
    summary = {
      ...summary,
      status: 'public-gate-passed',
      sourceSessionId,
      sourcePostId,
      threadId: end.threadId,
      publicInputSha256: sha(intent),
      candidate: final,
      gate: gate.data,
      twinNodeId: checkpoint.data.nodeId,
      chiefCalls,
      modelEvidence: readBenchmarkModelEvidence(),
      scope: 'public gate only; no hold-out score assigned',
    };
  } catch (error) {
    summary.error = String(error.message ?? error).slice(0, 1500);
    process.exitCode = 1;
  } finally {
    try {
      await runtime?.stop();
    } finally {
      try {
        await bridge.release();
      } catch (error) {
        summary.releaseError = String(error.message ?? error).slice(0, 300);
        process.exitCode = 1;
      }
      summary.modelEvidence = readBenchmarkModelEvidence();
      summary.budgetUsage = bridge.totals();
      summary.finishedAt = Date.now();
      persist('result.json', summary);
    }
  }
  console.log(
    JSON.stringify({
      arm: v.arm,
      status: summary.status,
      contractDigest: digest,
      out,
    }),
  );
}
