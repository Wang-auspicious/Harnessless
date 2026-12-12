import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  createChiefThreadHandlers,
  getChiefThread,
} from '../../src/main/bots/chief-thread-tools.ts';

test('the production thread entry audits Wave 0 rejection, projects its Twin decision and drains the thread priority queue', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'forge-topology-admission-'));
  const repo = join(temp, 'repo');
  mkdirSync(repo);
  mkdirSync(join(repo, 'contracts'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Verifier', '-c', 'user.email=test@localhost', ...args],
      {cwd: repo, encoding: 'utf8', windowsHide: true},
    );
  git('init', '-q', '-b', 'main');
  writeFileSync(
    join(repo, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {strict: true, noEmit: true, types: []},
      include: ['**/*.ts'],
    }),
  );
  writeFileSync(
    join(repo, 'contracts', 'dto.ts'),
    "export const n:number='bad';\n",
  );
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f'])
    writeFileSync(join(repo, name + '.txt'), name);
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const old = process.env.MAX_ACTIVE_THREADS;
  process.env.MAX_ACTIVE_THREADS = '1';
  const runtime = new ForgeRuntime({
    dataDir: join(temp, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {session} = await runtime.master.onboardFolder({folderPath: repo});
    const posted = await runtime.master.collab.postToChannel(session.id, {
      content:
        'Exercise registration and compiler gates on this engineering repository.',
      allowCli: false,
    });
    const ctx = {
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourcePostId: posted.post.id,
        sourceSessionId: session.id,
        channelId: posted.post.channelId,
        authorizedRepoIds: [session.repoId],
        language: 'en' as const,
        readOnly: false,
      },
    };
    const tools = createChiefThreadHandlers(ctx);
    const paths = ['a', 'b', 'c', 'd', 'e', 'f'].map(x => x + '.txt');
    const spec = {
      title: 'compile-gate',
      goal: 'Verify the frozen contract',
      repoId: session.repoId,
      mode: 'auto' as const,
      targetFiles: paths,
    };
    const first = await tools.thread_spawn(spec);
    assert.equal(first.status, 'ready');
    const normal = await tools.thread_spawn({
      ...spec,
      title: 'normal',
      priority: 'low',
    });
    assert.equal(normal.status, 'queued');
    const urgent = await tools.thread_spawn({
      ...spec,
      title: 'urgent',
      botId: 'architect-lead',
      slot: 'priority-test',
      autoStart: false,
      priority: 'urgent',
    });
    assert.equal(urgent.status, 'queued');
    assert.equal(normal.worktreePath, '');
    assert.equal(urgent.terminalId, null);
    const body = {
      role: 'worker',
      botId: 'agent-engineer',
      title: 'API',
      goal: 'Change authorized fields',
      readOnly: false,
      estimatedSloc: 200,
    };
    const refused = await tools.thread_fanout_subagents({
      threadId: first.id,
      subtasks: [
        {...body, fileScope: paths.slice(0, 3)},
        {...body, title: 'UI', fileScope: paths.slice(3)},
      ],
    });
    assert.equal(refused.blocked, true);
    assert.equal(refused.decision.effect, 'block_until_freeze');
    assert.deepEqual(refused.workers, []);
    const audit = runtime.store.db
      .prepare(
        'SELECT session_id,input_json,output_json FROM v4_command_audit WHERE execution_id=?',
      )
      .get(refused.decisionId);
    assert.equal(audit?.session_id, session.id);
    assert.equal(
      JSON.parse(String(audit.input_json)).compileReceiptFresh,
      false,
    );
    const graph = runtime.master.superagent.getTwinGraph(
      session.id,
      'en',
      first.id,
    );
    assert.ok(
      graph.nodes.some(
        n =>
          n.routing?.decisionId === refused.decisionId &&
          n.routing.effect === 'block_until_freeze',
      ),
    );
    const history = runtime.store.db
      .prepare(
        "SELECT data_json FROM chief_thread_events WHERE thread_id=? AND kind='wave0'",
      )
      .get(first.id);
    assert.ok(
      JSON.parse(String(history?.data_json)).compilers.some(
        (c: {exitCode: number}) => c.exitCode !== 0,
      ),
    );
    const until = Date.now() + 30000;
    while (
      getChiefThread(runtime.store, urgent.id)?.status !== 'ready' &&
      Date.now() < until
    )
      await delay(50);
    assert.equal(getChiefThread(runtime.store, urgent.id)?.status, 'ready');
    assert.equal(getChiefThread(runtime.store, normal.id)?.status, 'queued');
    assert.equal(
      getChiefThread(runtime.store, urgent.id)?.sourcePostId,
      posted.post.id,
    );
    assert.equal(git('status', '--porcelain').trim(), '');
    if (process.env.FORGE_TOPOLOGY_EVIDENCE_DIR) {
      writeFileSync(
        join(
          process.env.FORGE_TOPOLOGY_EVIDENCE_DIR,
          'admission-receipts.json',
        ),
        JSON.stringify(
          {
            decisionId: refused.decisionId,
            workersStarted: refused.workers.length,
            commandAudit: audit,
            twin: graph.nodes.find(
              n => n.routing?.decisionId === refused.decisionId,
            ),
            wave0: JSON.parse(String(history?.data_json)),
            initial: {normal: normal.status, urgent: urgent.status},
            afterRelease: {
              normal: getChiefThread(runtime.store, normal.id)?.status,
              urgent: getChiefThread(runtime.store, urgent.id)?.status,
            },
            retainedPost: posted.post.id,
          },
          null,
          2,
        ) + '\n',
      );
    }
  } finally {
    await runtime.stop();
    if (old === undefined) delete process.env.MAX_ACTIVE_THREADS;
    else process.env.MAX_ACTIVE_THREADS = old;
    await rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});
