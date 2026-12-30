import {
  checkThreadOperation,
  turnHostPermission,
} from '../../src/main/session/project-operation-permission.ts';
import {draftWriterCeiling} from '../../src/main/spec-workflow/draft-document-gate.ts';
import {qaDraftHistory} from '../../src/main/spec-workflow/draft-restart.ts';
import {recordCheckpointMemory} from '../../src/main/memory/checkpoint-memory.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {
  BENCHMARK_MODEL_LOCK_ENV,
  BENCHMARK_MODEL_LOCK_VALUE,
} from '../../src/main/providers/benchmark-model-lock.ts';
import {join} from 'node:path';
import {test} from 'node:test';
import {parsePiJsonlOutput} from '../../src/main/providers/local-cli-discovery.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import {
  createChiefThreadHandlers,
  getChiefThread,
} from '../../src/main/bots/chief-thread-tools.ts';

test('chief threads use real worktrees and PTYs, restrict writes, and advance only from tested Git trees', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'chief-thread-v1-'));
  const root = join(temp, 'repo');
  mkdirSync(root);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Verifier', '-c', 'user.email=test@localhost', ...args],
      {cwd, encoding: 'utf8', windowsHide: true},
    ).trim();
  git(root, 'init', '-b', 'main');
  writeFileSync(join(root, 'a.txt'), 'main');
  writeFileSync(
    join(root, 'a.test.mjs'),
    "import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {test} from 'node:test';test('valid content',()=>assert.ok(['main','chief-write'].includes(readFileSync(new URL('./a.txt',import.meta.url),'utf8').trim())));",
  );
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({scripts: {test: 'node --test'}}),
  );
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'baseline');
  const original = git(root, 'rev-parse', 'HEAD');
  const runtime = new ForgeRuntime({
    dataDir: join(temp, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const detail = await runtime.master.onboardFolder({folderPath: root});
    const user = await runtime.master.collab.postToChannel(detail.session.id, {
      content: 'Run the isolated thread verification.',
      channelId: runtime.master.collab.getPrimaryChannelId(detail.session.id),
      allowCli: false,
    });
    const context = {
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourceSessionId: detail.session.id,
        sourcePostId: user.post.id,
        channelId: user.post.channelId,
        language: 'en' as const,
        readOnly: false,
        authorizedRepoIds: [detail.session.repoId],
      },
    };
    const actions = createChiefThreadHandlers(context);
    const spec = {
      repoId: detail.session.repoId,
      title: 'Isolated thread',
      goal: 'Exercise real gates',
      mode: 'auto' as const,
      targetFiles: ['a.txt'],
    };
    const proof: Record<string, unknown> = {
      sourceSessionId: detail.session.id,
      sourcePostId: user.post.id,
      originalHead: original,
    };
    const denied = createChiefThreadHandlers({
      ...context,
      invocationSource: {...context.invocationSource, readOnly: true},
    });
    await assert.rejects(denied.thread_spawn(spec));
    const thread = await actions.thread_spawn(spec);
    assert.equal(thread.sourcePostId, user.post.id);
    assert.equal(thread.sessionId, detail.session.id);
    assert.equal((await actions.thread_spawn(spec)).id, thread.id);
    assert.notEqual(thread.worktreePath, root);
    assert.equal(git(thread.worktreePath, 'rev-parse', 'HEAD'), original);
    assert.equal(
      runtime.master.superagent.getTwinGraph(thread.sessionId).nodes[0]
        ?.checkpointHash,
      original,
    );
    if (process.env.CHIEF_VERIFY_LIVE_PI === '1') {
      const response = await actions.thread_fanout_subagents({
        threadId: thread.id,
        subtasks: [
          {
            role: 'reader',
            botId: 'agent-engineer',
            title: 'Inspect tracked text',
            goal: 'Report the exact value in a.txt.',
            fileScope: ['a.txt'],
            readOnly: true,
          },
          {
            role: 'critic',
            botId: 'agent-architect',
            title: 'Inspect package scripts',
            goal: 'Report the test script from package.json.',
            fileScope: ['package.json'],
            readOnly: true,
          },
        ],
      });
      assert.equal(response.workers.length, 2);
      for (const worker of response.workers)
        assert.equal(worker.model, 'opencode-go/deepseek-v4.1-flash');
      assert.ok(response.workers.some(w => w.summary.includes('main')));
      assert.ok(response.workers.some(w => w.summary.includes('node --test')));
      proof.readFanout = response;
      const wrote = await actions.thread_steer({
        threadId: thread.id,
        action: 'continue',
        instruction:
          'Change the contents of the existing a.txt to exactly chief-write with no other changes.',
      });
      assert.equal(
        readFileSync(join(thread.worktreePath, 'a.txt'), 'utf8').trim(),
        'chief-write',
      );
      assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'main');
      proof.write = wrote;
      const candidateGate = await actions.verify_run_gates({
        threadId: thread.id,
        gateSuite: 'fast',
      });
      assert.ok(candidateGate.passed);
      proof.gateOnCandidate = candidateGate;
      await actions.twin_update_checkpoint({
        threadId: thread.id,
        nodeId: 'live-pi',
        action: 'advance',
        digest: 'Git candidate passed repository tests',
      });
      await actions.thread_steer({
        threadId: thread.id,
        action: 'rollback',
        checkpointId: 'base',
        instruction: 'Restore baseline after live candidate',
      });
      assert.equal(git(thread.worktreePath, 'rev-parse', 'HEAD'), original);
      proof.rollback = runtime.master.superagent.getTwinGraph(
        thread.sessionId,
      ).rollbackHistory;
      assert.ok((proof.rollback as unknown[]).length);
    }
    await assert.rejects(
      actions.twin_update_checkpoint({
        threadId: thread.id,
        nodeId: 'unit',
        action: 'advance',
        digest: 'passing?',
      }),
    );
    const receipt = await actions.verify_run_gates({
      threadId: thread.id,
      gateSuite: 'fast',
    });
    assert.equal(receipt.passed, true, receipt.stderr);
    assert.equal(receipt.commitSha, original);
    assert.equal(receipt.exitCode, 0);
    await assert.rejects(
      actions.verify_run_gates({threadId: thread.id, gateSuite: 'ui_probe'}),
      /仓库未定义所选门禁/,
    );
    assert.equal(getChiefThread(runtime.store, thread.id)?.status, 'ready');
    const node = await actions.twin_update_checkpoint({
      threadId: thread.id,
      nodeId: 'tested',
      action: 'advance',
      digest: 'actual exit 0',
    });
    assert.ok('commitSha' in node && node.commitSha === original);
    const bot = 'chief-supervisor';
    const baselineMemory = recordCheckpointMemory(
      runtime.store,
      runtime.master,
      thread,
      bot,
      'base',
      'original evidence',
      'Base ground truth alpha',
    );
    const superseded = recordCheckpointMemory(
      runtime.store,
      runtime.master,
      thread,
      bot,
      'tested',
      'candidate evidence',
      'Candidate hypothesis zephyr',
    );
    runtime.master.botWorkspaces.appendDailyMemory(
      bot,
      'User-authored unrelated zephyr note',
    );
    assert.ok(
      runtime.master.botWorkspaces
        .search(bot, 'zephyr')
        .some(row => row.text.includes(superseded.marker)),
    );

    writeFileSync(join(thread.worktreePath, 'a.txt'), 'child');
    git(thread.worktreePath, 'add', 'a.txt');
    git(thread.worktreePath, 'commit', '-m', 'child');
    await assert.rejects(
      actions.twin_update_checkpoint({
        threadId: thread.id,
        nodeId: 'invalid',
        action: 'advance',
        digest: 'stale gate receipt',
      }),
    );
    const failedGate = await actions.verify_run_gates({
      threadId: thread.id,
      gateSuite: 'fast',
    });
    assert.equal(failedGate.passed, false, JSON.stringify(failedGate));
    assert.notEqual(failedGate.exitCode, 0);
    proof.failedGate = failedGate;
    await actions.thread_steer({
      threadId: thread.id,
      action: 'rollback',
      checkpointId: 'base',
      instruction: 'Restore tested baseline',
    });
    const select = (doc: string) =>
      runtime.store.db
        .prepare(
          'SELECT valid_until FROM memory_facts WHERE source_document_id=?',
        )
        .all(doc);
    assert.ok(select(superseded.documentId).length);
    assert.ok(
      select(superseded.documentId).every(
        r => typeof r.valid_until === 'string',
      ),
    );
    assert.ok(
      select(baselineMemory.documentId).every(r => r.valid_until === null),
    );
    assert.equal(
      runtime.master.botWorkspaces
        .search(bot, 'zephyr')
        .some(row => row.text.includes('Candidate hypothesis')),
      false,
    );
    assert.ok(
      runtime.master.botWorkspaces
        .search(bot, 'zephyr')
        .some(row => row.text.includes('User-authored')),
    );
    const recalled = runtime.hindsight.recall({
      hubId: detail.session.hubId,
      executionMode: 'live',
      query: 'zephyr',
    });
    assert.ok(
      recalled.hits.every(
        hit => !hit.content.includes('Candidate hypothesis zephyr'),
      ),
    );
    const rows = runtime.store.db
      .prepare(
        'SELECT id,retracted_at,files_updated FROM chief_checkpoint_memory_sources WHERE thread_id=?',
      )
      .all(thread.id);
    proof.memoryRetractions = rows;

    assert.equal(git(thread.worktreePath, 'rev-parse', 'HEAD'), original);
    assert.equal(git(root, 'rev-parse', 'HEAD'), original);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'main');
    const child = {
      role: 'writer',
      botId: 'agent-engineer',
      title: 'A',
      goal: 'change file',
      fileScope: ['a.txt'],
      readOnly: false,
    };
    await assert.rejects(
      actions.thread_fanout_subagents({
        threadId: thread.id,
        subtasks: [child, {...child, title: 'B', fileScope: ['outside.txt']}],
      }),
      /授权/,
    );
    assert.equal(getChiefThread(runtime.store, thread.id)?.status, 'failed');
    assert.deepEqual(
      createChiefThreadHandlers({
        ...context,
        invocationSource: {...context.invocationSource, authorizedRepoIds: []},
      }).thread_list_status({}),
      [],
    );
    const workflow = await runtime.master.specWorkflows.startWorkflow({
      workspacePath: root,
      repoId: detail.session.repoId,
      changeId: 'search',
      rawRequest: 'Describe a local search feature.',
    });
    const draft = {
      ...spec,
      mode: 'single_worker' as const,
      threadKind: 'engineering' as const,
      botId: 'pm-analyst',
      autoStart: false,
      targetFiles: ['docs/changes/search/proposal.md'],
    };
    let resume!: () => void;
    let claimed!: () => void;
    const hold = new Promise<void>(resolve => {
      resume = resolve;
    });
    const started = new Promise<void>(resolve => {
      claimed = resolve;
    });
    const provision = runtime.worktrees.provisionWorktree.bind(
      runtime.worktrees,
    );
    t.mock.method(
      runtime.worktrees,
      'provisionWorktree',
      async (input: Parameters<typeof provision>[0]) => {
        claimed();
        await hold;
        return provision(input);
      },
      {times: 1},
    );
    const author = actions.thread_spawn({
      ...draft,
      title: 'Draft search',
      goal: 'Write the proposal.',
    });
    const duplicate = await Promise.race([
      started,
      author.then(() => assert.fail('missing active author')),
    ])
      .then(() =>
        actions.thread_spawn({
          ...draft,
          title: 'Clarify search',
          goal: 'Clarify the proposal.',
        }),
      )
      .finally(resume);
    const initial = await author;
    assert.equal(duplicate.id, initial.id);
    assert.equal(duplicate.status, 'starting');
    assert.equal(initial.status, 'ready');
    await t.test(
      'a rejected QA response survives re-dispatch and blocks an identical stateless proposal',
      () => {
        const {db} = runtime.store;
        const key = 'approved-inputs';
        const ledger = (baseline = key) =>
          qaDraftHistory(db, initial.repoId, baseline);
        const request = {
          toolFree: true,
          schema: true,
          baseCommit: original,
          systemHash: 'system-a',
          promptHash: 'prompt-a',
        };
        const prior = ledger();
        assert.equal(prior.rejected, undefined);
        prior.check(request);
        prior.check(request);
        db.prepare(
          "INSERT INTO chief_thread_events(thread_id,kind,data_json,created_at) VALUES(?, 'qa-draft-rejected', ?, 'now')",
        ).run(
          initial.id,
          JSON.stringify(prior.rejection('preserved plan', request)),
        );
        const again = ledger();
        assert.equal(again.rejected, 'preserved plan');
        assert.throws(() => again.check(request), /UNCHANGED_QA_REQUEST/);
        again.check({...request, promptHash: 'revised'});
        again.check({...request, baseCommit: 'new'});
        again.check({...request, systemHash: 'new'});
        again.check({...request, toolFree: false});
        ledger('other-baseline').check(request);
        assert.equal(
          qaDraftHistory(db, 'other-project', key).rejected,
          undefined,
        );
      },
    );
    const permission = turnHostPermission(
      runtime.store,
      detail.session,
      true,
      undefined,
      undefined,
      undefined,
      {
        workflows: () => runtime.master.specWorkflows.store.list(root),
        enabled: id => id === 'pm-analyst',
        coordinatorName: () => 'Coordinator',
      },
    );
    const request = {
      action: 'continue',
      threadId: initial.id,
      instruction: 'Clarify the proposal.',
      senderKind: 'bot',
      senderName: 'Coordinator',
    } as const;
    assert.ok(permission.consume('thread_steer', request));
    const resumeAuthor = {
      threadId: initial.id,
      instruction:
        'Correct the original proposal using the validation receipt.',
    };
    assert.ok(permission.consume('thread_resume', resumeAuthor));
    const explicit = {
      ...resumeAuthor,
      readOnly: false,
      description: 'Correct proposal',
    };
    assert.ok(permission.consume('thread_resume', explicit));
    assert.ok(
      permission.consume('thread_steer', {...request, readOnly: false}),
    );
    for (const change of [
      {readOnly: 'false'},
      {readOnly: null},
      {senderKind: 'human'},
      {targetFiles: ['other.md']},
      {model: 'other'},
      {threadId: thread.id},
      {instruction: ''},
    ])
      assert.equal(
        permission.consume('thread_resume', {...explicit, ...change}),
        false,
      );
    const claimedHuman = {...request, senderKind: 'human'};
    const normalized = permission.normalizeDispatch(
      'thread_steer',
      claimedHuman,
    );
    assert.deepEqual(normalized, request);
    assert.ok(permission.consume('thread_steer', normalized));
    assert.equal(claimedHuman.senderKind, 'human');
    assert.throws(
      () =>
        permission.normalizeDispatch('thread_steer', {
          ...claimedHuman,
          senderName: 'Other',
        }),
      /sender/,
    );
    assert.throws(
      () =>
        permission.normalizeDispatch('thread_steer', {
          ...claimedHuman,
          model: 'other',
        }),
      /sender/,
    );
    for (const change of [
      {senderKind: 'human'},
      {senderName: 'Other'},
      {threadId: thread.id},
      {action: 'rollback'},
      {model: 'other'},
    ])
      assert.ok(!permission.consume('thread_steer', {...request, ...change}));
    t.mock.method(runtime.master.gateway, 'invokeAgentModel', async () => {
      throw Error('Codex app-server hard ceiling exceeded');
    });
    await assert.rejects(
      actions.thread_steer({
        ...request,
        instruction:
          '按评审 CRIT-R1-1 定向修复 docs/changes/search/specs/index/spec.md 第72行。只改该处。',
      }),
      /DRAFT_TARGET_MISMATCH.*specs\/index\/spec\.md/,
    );
    await assert.rejects(
      actions.thread_resume({
        threadId: initial.id,
        instruction: '请按评审更新 docs\\changes\\search\\prd.md。',
      }),
      /DRAFT_TARGET_MISMATCH.*prd\.md/,
    );
    await assert.rejects(
      actions.thread_spawn({
        ...draft,
        autoStart: true,
        title: 'Revisit scope',
        goal: 'For CRIT-R1-2 update docs/changes/search/prd.md only.',
      }),
      /DRAFT_TARGET_MISMATCH.*prd\.md/,
    );
    await assert.rejects(
      actions.thread_steer(request),
      /hard ceiling exceeded/,
    );
    const failed = runtime.store.db.prepare(
      "SELECT count(*) n FROM chief_thread_events WHERE kind='worker-failed' AND thread_id=?",
    );
    assert.equal(failed.get(initial.id)?.n, 1);
    const interrupted = runtime.store.db
      .prepare(
        `SELECT json_extract(r.data_json,'$.receipt.error') AS reason
         FROM chief_thread_events r JOIN chief_thread_events q
           ON q.thread_id=r.thread_id AND q.kind='worker-request' AND q.id<r.id
          AND json_extract(q.data_json,'$.workerId')=json_extract(r.data_json,'$.workerId')
          AND json_extract(q.data_json,'$.receipt.promptHash')=json_extract(r.data_json,'$.receipt.promptHash')
         WHERE r.thread_id=? AND r.kind='worker-provider-failure'
         ORDER BY r.id DESC LIMIT 1`,
      )
      .get(initial.id);
    assert.equal(interrupted?.reason, 'hard_ceiling_timeout');
    const held = () =>
      draftWriterCeiling(runtime.store.db, workflow, draft.targetFiles[0]!);
    assert.equal(held()?.threadId, initial.id);
    const handoff = {
      threadId: initial.id,
      targetBotId: 'architect-lead',
      reason: 'Have another writer try the same assignment.',
    };
    const gate = () =>
      checkThreadOperation(
        runtime.store,
        detail.session,
        'thread_reassign',
        handoff,
        id => runtime.master.specWorkflows.store.get(id),
        undefined,
        () => runtime.master.specWorkflows.store.list(root),
      );
    assert.throws(gate, /DRAFT_HARD_CEILING/);
    await assert.rejects(
      actions.thread_reassign(handoff),
      /DRAFT_HARD_CEILING/,
    );
    assert.equal(getChiefThread(runtime.store, initial.id)?.botId, draft.botId);
    await assert.rejects(
      actions.thread_resume({
        threadId: initial.id,
        instruction: 'Reword the same assignment and try it again.',
      }),
      /DRAFT_HARD_CEILING/,
    );
    assert.equal(failed.get(initial.id)?.n, 1);
    assert.equal(
      draftWriterCeiling(
        runtime.store.db,
        {...workflow, id: 'unrelated'},
        draft.targetFiles[0]!,
      ),
      undefined,
    );
    mkdirSync(join(root, 'docs/changes/search'), {recursive: true});
    writeFileSync(
      join(root, draft.targetFiles[0]!),
      'Actual new scope and content.',
    );
    assert.equal(held(), undefined);
    assert.throws(gate, /DRAFT_AUTHOR_REQUIRED/);
    await assert.rejects(
      actions.thread_reassign(handoff),
      /DRAFT_AUTHOR_REQUIRED/,
    );
    assert.equal(getChiefThread(runtime.store, initial.id)?.botId, draft.botId);
    assert.equal(failed.get(initial.id)?.n, 1);
    await t.test(
      'overlapping draft authors read the preceding publication before proposing edits',
      async sub => {
        const dir = 'docs/changes/search/';
        const rules = dir + 'specs/index/spec.md';
        const design = dir + 'design.md';
        const document = (type: string, body: string) =>
          `---\nid: search-${type}\nproject: search\ndescription: Search\ntype: ${type}\nversion: 1.0.0\nstatus: draft\ndepends_on: []\nupdated_at: 2026-01-01\n---\n\n# Search\n\n${body}\n`;
        mkdirSync(join(root, dir, 'specs/index'), {recursive: true});
        writeFileSync(
          join(root, dir, 'prd.md'),
          document(
            'prd',
            'GIVEN a site WHEN searching THEN it SHALL return matches.',
          ),
        );
        writeFileSync(join(root, rules), document('spec', 'Old contract'));
        writeFileSync(join(root, design), document('design', 'Old design'));
        const spawn = (file: string) =>
          actions.thread_spawn({
            ...draft,
            botId: 'architect-lead',
            targetFiles: [file],
            title: file,
            goal: 'Align the search contract.',
          });
        const writer = await spawn(rules);
        const reader = await spawn(design);
        let started!: () => void;
        let release!: () => void;
        const entered = new Promise<void>(resolve => {
          started = resolve;
        });
        const overlap = new Promise<void>(resolve => {
          release = resolve;
        });
        const dependent = createChiefThreadHandlers({
          ...context,
          invocationSource: {
            ...context.invocationSource,
            onWorkerWait: (_operation: string, waiting: boolean) => {
              if (waiting) release();
            },
          },
        });
        sub.mock.method(
          runtime.master.gateway,
          'invokeAgentModel',
          async ({userPrompt, cwd}: {userPrompt: string; cwd: string}) => {
            const upstream = userPrompt.includes(
              'Publish the new lookup rule.',
            );
            if (upstream) {
              started();
              await overlap;
            }
            const file = upstream ? rules : design;
            const body =
              upstream || userPrompt.includes('lookup(query, limit)')
                ? 'lookup(query, limit)'
                : 'lookup(query)';
            writeFileSync(
              join(cwd, file),
              document(upstream ? 'spec' : 'design', body),
            );
            return {
              mode: 'live-api',
              providerName: 'fixture',
              modelLabel: 'fixture',
              text: 'Updated.',
            };
          },
        );
        const publication = actions.thread_steer({
          ...request,
          threadId: writer.id,
          instruction: 'Publish the new lookup rule.',
        });
        await Promise.race([
          entered,
          publication.then(() => assert.fail('missing author')),
        ]);
        const next = dependent
          .thread_steer({
            ...request,
            threadId: reader.id,
            instruction: 'Align the design with the latest rule.',
          })
          .finally(release);
        const results = await Promise.allSettled([publication, next]);
        for (const result of results)
          if (result.status === 'rejected') throw result.reason;
        assert.match(
          readFileSync(join(root, design), 'utf8'),
          /lookup\(query, limit\)/,
        );
        const evidence = runtime.store.db
          .prepare(
            "SELECT kind FROM chief_thread_events WHERE (thread_id=? AND kind='draft-documents-written') OR (thread_id=? AND kind='worker-request') ORDER BY id",
          )
          .all(writer.id, reader.id);
        assert.deepEqual(
          evidence.map(row => row.kind),
          ['draft-documents-written', 'worker-request'],
        );
      },
    );
    if (process.env.CHIEF_VERIFY_EVIDENCE) {
      proof.mainHeadAfter = git(root, 'rev-parse', 'HEAD');
      proof.trackedMainChanges = git(root, 'status', '--porcelain');
      writeFileSync(
        process.env.CHIEF_VERIFY_EVIDENCE,
        JSON.stringify(proof, null, 2) + '\n',
        'utf8',
      );
    }
  } finally {
    await runtime.stop();
    await rm(temp, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

test('the locked benchmark host issues a read-only native monitor only for its explicit repo registration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chief-locked-terminal-'));
  const path = join(dir, 'repo');
  mkdirSync(path);
  const prev = process.env[BENCHMARK_MODEL_LOCK_ENV];
  const runtime = new ForgeRuntime({
    dataDir: join(dir, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    await runtime.start();
    const {session} = await runtime.master.onboardFolder({folderPath: path});
    const post = await runtime.master.collab.postToChannel(session.id, {
      content: 'Verify the isolated terminal.',
      allowCli: false,
    });
    runtime.store.db
      .prepare(
        "UPDATE v4_master_sessions SET session_kind='benchmark' WHERE id=?",
      )
      .run(session.id);
    process.env[BENCHMARK_MODEL_LOCK_ENV] = BENCHMARK_MODEL_LOCK_VALUE;
    const actions = createChiefThreadHandlers({
      master: runtime.master,
      store: runtime.store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourceSessionId: session.id,
        sourcePostId: post.post.id,
        channelId: post.post.channelId,
        language: 'en',
        readOnly: false,
        authorizedRepoIds: [session.repoId],
      },
    });
    const spec = {
      repoId: session.repoId,
      title: 'locked',
      goal: 'verify host authorization',
      mode: 'auto' as const,
    };
    await assert.rejects(actions.thread_spawn(spec), /宿主/);
    runtime.master.registerChiefBenchmarkSession(session.id);
    const thread = await actions.thread_spawn(spec);
    assert.equal(thread.status, 'ready');
  } finally {
    if (prev === undefined) delete process.env[BENCHMARK_MODEL_LOCK_ENV];
    else process.env[BENCHMARK_MODEL_LOCK_ENV] = prev;
    await runtime.stop();
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
});

test('an async worker owns its stream and completion after its caller finishes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chief-stream-'));
  const folder = join(root, 'project');
  mkdirSync(folder);
  const runtime = new ForgeRuntime({
    dataDir: join(root, 'data'),
    seedDemoOnEmpty: false,
  });
  try {
    const {master, store} = runtime;
    const {session} = await master.onboardFolder({folderPath: folder});
    const {post} = await master.collab.postToChannel(session.id, {
      content: 'Inspect the folder',
      allowCli: false,
    });
    const caller = new AbortController();
    const handlers = createChiefThreadHandlers({
      master,
      store,
      runner: runtime.runner,
      worktrees: runtime.worktrees,
      dataDir: runtime.dataDir,
      invocationSource: {
        sourceSessionId: session.id,
        sourcePostId: post.id,
        channelId: post.channelId,
        language: 'en',
        readOnly: false,
        authorizedRepoIds: [session.repoId],
        signal: caller.signal,
      },
    });
    let start!: () => void;
    let emit!: (value: string) => void;
    const dispatched = new Promise<void>(resolve => {
      start = resolve;
    });
    const settled = new Promise<void>(resolve => {
      master.collab.onChiefBatchReady = () => resolve();
    });
    master.botWorkspaces.update('qa-visual-verifier', {
      primaryCli: 'codex',
      model: 'gpt-6-luna',
    });
    let review:
      Parameters<typeof master.gateway.invokeAgentModel>[0] | undefined;
    master.gateway.invokeAgentModel = async input => {
      review = input;
      await dispatched;
      emit = input.onResponseText!;
      emit('Inspect');
      emit('Inspecting');
      return {
        mode: 'live-api',
        modelLabel: 'fixture',
        providerName: 'fixture',
        text: 'Inspection complete.',
      };
    };
    const worker = await handlers.thread_spawn({
      repoId: session.repoId,
      botId: 'qa-visual-verifier',
      threadKind: 'research',
      title: 'Inspect',
      goal: 'Inspect the project',
      autoStart: true,
    });
    caller.abort();
    start();
    await settled;
    assert.equal(review?.cwd, session.workspacePath);
    assert.equal(review?.readOnly, true);
    assert.equal(review?.scopedWorktree, true);
    assert.equal(review?.inheritExternalMcp, false);
    assert.equal(review?.resumeSessionId, undefined);
    assert.equal(review?.extraEnv, undefined);
    assert.equal(
      store.db
        .prepare('SELECT status FROM chief_threads WHERE id=?')
        .get(worker.id)?.status,
      'done',
    );
    emit('late output');
    const replies = store.db
      .prepare(
        "SELECT json_extract(data_json, '$.text') AS text FROM chief_thread_events WHERE thread_id=? AND kind='assistant-message' ORDER BY id",
      )
      .all(worker.id);
    assert.deepEqual(
      replies.map(x => x.text),
      ['Inspection complete.'],
    );
    await assert.rejects(
      handlers.thread_steer({
        threadId: worker.id,
        action: 'pause',
        instruction: 'Pause inspection',
      }),
      /调用已取消/,
    );
  } finally {
    await runtime.stop();
    await rm(root, {recursive: true, force: true});
  }
});

test('Pi usage distinguishes missing measurements, sums assistant turns, and drops repeated turn-end events', () => {
  const first = {
    role: 'assistant',
    content: [{type: 'text', text: 'Ok'}],
    usage: {input: 10, output: 2, cacheRead: 3, cacheWrite: 0, totalTokens: 15},
    contextWindow: 100,
  };
  const last = {
    ...first,
    usage: {input: 12, output: 3, cacheRead: 1, cacheWrite: 0, totalTokens: 16},
  };
  const log = [
    {type: 'message_end', message: first},
    {type: 'turn_end', message: first},
    {type: 'message_end', message: last},
  ]
    .map(e => JSON.stringify(e))
    .join('\n');
  assert.deepEqual(parsePiJsonlOutput(log).usage, {
    input: 22,
    output: 5,
    cacheRead: 4,
    cacheWrite: 0,
    totalTokens: 31,
    lastContextTokens: 16,
    contextWindow: 100,
  });
  assert.equal(parsePiJsonlOutput('text').usage, null);
  const unknown = parsePiJsonlOutput(
    JSON.stringify({
      type: 'message_end',
      message: {role: 'assistant', content: [], usage: {input: 5}},
    }),
  ).usage;
  assert.equal(unknown?.totalTokens, null);
  assert.equal(unknown?.contextWindow, null);
});

test('native recovery uses the final Pi outcome without promoting an interim tool call or a later failure', () => {
  const end = (reason: string, text: string, errorMessage?: string) =>
    JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: reason,
        errorMessage,
        content: [{type: 'text', text}],
      },
    });
  const interrupted = end('error', '', 'Connection error.');
  const tool = end('toolUse', 'Reading the source');
  const final = end('stop', 'Recovered review');
  const parse = (...lines: string[]) => parsePiJsonlOutput(lines.join('\n'));
  assert.equal(parse(interrupted, tool).failure, 'Connection error.');
  assert.equal(
    parse(interrupted, end('stop', '')).failure,
    'Connection error.',
  );
  assert.equal(parse(interrupted, tool, final).text, 'Recovered review');
  assert.equal(parse(interrupted, tool, final).failure, undefined);
  assert.equal(
    parse(final, end('aborted', '', 'Cancelled')).failure,
    'Cancelled',
  );
});
