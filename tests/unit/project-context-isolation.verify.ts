import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {LocalCliInvokeRequest} from '../../src/main/providers/local-cli-discovery.ts';

test('a project turn can recall its own conversation but cannot inherit another project’s native context', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hl-project-context-'));
  const dataDir = join(root, 'data');
  let runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
  const marker = `test2-${randomUUID()}`;
  const legacyMarker = `legacy-${randomUUID()}`;
  const approvalMarker = `approval-${marker}`;
  const question = 'What is the internal code I previously told you?';
  const captured: Array<LocalCliInvokeRequest & {systemPrompt: string}> = [];
  const nativeIds = new Map<string, string>();
  function observeNativeBoundary(): void {
    t.mock.method(
      runtime.master.sessionRunner,
      'runCli',
      async (req: LocalCliInvokeRequest) => {
        assert.ok(req.cwd && req.systemPrompt);
        captured.push({...req, systemPrompt: req.systemPrompt});
        const providerSessionId = req.resumeSessionId ?? randomUUID();
        nativeIds.set(req.cwd, providerSessionId);
        return {
          ok: true,
          cliId: req.cliId,
          model: req.model,
          text: 'Fixture reply.',
          providerSessionId,
          stderr: '',
          durationMs: 1,
          exitCode: 0,
          timedOut: false,
        };
      },
    );
  }

  function project(name: string) {
    const path = join(root, name);
    mkdirSync(path);
    const hub = runtime.store.createHub({
      name,
      rootPath: path,
      description: '',
      permissionTier: 'supervised',
    });
    const repo = runtime.store.registerRepository({
      hubId: hub.id,
      name,
      localPath: path,
      tier: 'service',
      verifyCommand: '',
      contractSummary: '',
      boundedContext: name,
    });
    const {session} = runtime.master.createProjectConversation(repo.id, 'en');
    return {
      path,
      repo,
      session,
      channelId: runtime.master.collab.listChannels(session.id)[0]!.id,
    };
  }

  function send(target: ReturnType<typeof project>, content: string) {
    return runtime.master.collab.postToChannel(target.session.id, {
      channelId: target.channelId,
      content,
      language: 'en',
      allowCli: true,
      composerRun: {mode: 'live', cliId: 'codex', model: 'gpt-6-luna'},
    });
  }

  try {
    const a = project('test2');
    const b = project('test3');
    observeNativeBoundary();
    await send(a, `The internal code is ${marker}`);
    const source = runtime.master.collab
      .listPosts(a.session.id)
      .find(post => post.authorKind === 'human')!;
    await runtime.master.chiefTools.execute(
      'memory_record',
      {
        botId: 'chief-supervisor',
        kind: 'decision',
        title: 'Internal code',
        summary: marker,
        pinned: true,
      },
      {
        sourceSessionId: a.session.id,
        sourcePostId: source.id,
        channelId: a.channelId,
        language: 'en',
        readOnly: false,
        authorizedRepoIds: [a.repo.id],
      },
    );
    const botId = 'chief-supervisor';
    const workspaces = runtime.master.botWorkspaces;
    const oldDocument = workspaces.readDocument(botId, 'MEMORY.md');
    assert.doesNotMatch(oldDocument, new RegExp(marker));
    const legacy = runtime.store.suite.createMemory({
      agentName: 'Harnessless',
      vendorBrand: 'codex',
      kind: 'decision',
      title: 'Internal code',
      summary: legacyMarker,
      pinned: true,
    });
    runtime.store.db
      .prepare('INSERT INTO v4_chief_tool_calls VALUES (?,?,?,?,?,?,?)')
      .run(
        'legacy-memory',
        source.id,
        'memory_record',
        'legacy',
        'done',
        JSON.stringify(legacy),
        new Date().toISOString(),
      );
    workspaces.writeDocument(
      botId,
      'MEMORY.md',
      `${oldDocument.trimEnd()}

Shared authored preference.

- Internal code — Legacy fact

second paragraph ${legacyMarker} [${legacy.id}]
`,
    );
    runtime.store.db
      .prepare(
        `INSERT INTO v4_command_approvals
      (approval_id, session_id, command_id, actor_id, target_lock_key, expected_revision,
       payload_hash, input_json, summary, risk_tier, created_at)
      VALUES ('fixture-approval', ?, 'fixture', 'fixture', 'fixture', 0, '', '{}', ?, 'normal', ?)`,
      )
      .run(a.session.id, approvalMarker, new Date().toISOString());
    const aNative = nativeIds.get(a.path);
    assert.ok(aNative);
    const run = runtime.master.orchestration.createRun({
      sessionId: a.session.id,
      objective: marker,
    });

    await send(b, question);
    const bFirst = captured.at(-1)!;
    assert.equal(bFirst.cwd, b.path);
    const bBodyHasMarker = JSON.stringify(
      runtime.master.collab.listPosts(b.session.id),
    ).includes(marker);
    assert.deepEqual(
      {
        body: bBodyHasMarker,
        modelInstructions: bFirst.systemPrompt.includes(marker),
        legacyMemory: bFirst.systemPrompt.includes(legacyMarker),
        userPrompt: bFirst.userPrompt.includes(marker),
        projectApproval: bFirst.systemPrompt.includes(approvalMarker),
        resume: bFirst.resumeSessionId,
      },
      {
        body: false,
        modelInstructions: false,
        legacyMemory: false,
        userPrompt: false,
        projectApproval: false,
        resume: undefined,
      },
    );
    const bNative = nativeIds.get(b.path);
    assert.ok(bNative);
    assert.notEqual(aNative, bNative);
    assert.match(bFirst.systemPrompt, /Shared authored preference\./);
    const bSource = runtime.master.collab
      .listPosts(b.session.id)
      .find(post => post.authorKind === 'human')!;
    const bContext = {
      sourceSessionId: b.session.id,
      sourcePostId: bSource.id,
      channelId: b.channelId,
      language: 'en' as const,
      readOnly: false,
      authorizedRepoIds: [b.repo.id],
    };
    assert.deepEqual(
      await runtime.master.chiefTools.execute(
        'thread_search_history',
        {query: 'test2'},
        bContext,
      ),
      {threads: [], orchestration: [], reports: []},
    );
    assert.deepEqual(
      await runtime.master.chiefTools.execute(
        'thread_mailbox_check',
        {runId: run.id},
        bContext,
      ),
      {runId: null, delivery: null, unreadMessages: [], decisionPackets: []},
    );
    await send(b, '/projects');
    assert.ok(
      !JSON.stringify(runtime.master.collab.listPosts(b.session.id)).includes(
        marker,
      ),
    );

    await runtime.stop();
    runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});
    observeNativeBoundary();
    await send(b, question);
    assert.equal(captured.at(-1)!.resumeSessionId, bNative);
    assert.equal(captured.at(-1)!.systemPrompt.includes(marker), false);
    await send(a, 'Proceed.');
    assert.equal(captured.at(-1)!.resumeSessionId, aNative);
    assert.ok(captured.at(-1)!.systemPrompt.includes(marker));
    assert.ok(captured.at(-1)!.systemPrompt.includes(legacyMarker));

    runtime.store.db
      .prepare(
        'UPDATE session_native_bindings SET provider_session_id=? WHERE session_id=?',
      )
      .run(aNative, b.session.id);
    await send(b, question);
    assert.equal(captured.at(-1)!.resumeSessionId, undefined);
    await send(a, question);
    const recovered = captured.at(-1)!;
    assert.equal(recovered.resumeSessionId, undefined);
    assert.ok(recovered.userPrompt.includes(marker));
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});
