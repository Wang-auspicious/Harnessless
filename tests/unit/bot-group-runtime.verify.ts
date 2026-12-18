import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {
  MAX_GROUP_CONCURRENT_TURNS,
  MAX_GROUP_HANDOFF_DEPTH,
  MAX_GROUP_HANDOFFS_PER_ROOT,
  botGroupMemberSessionId,
  isBotGroupMemberSession,
} from '../../src/shared/bot-group.ts';
import {BotGroupRuntime} from '../../src/main/bots/bot-group-runtime.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

function makeEnv(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const db = new DatabaseSync(join(root, 'group.sqlite'));
  db.exec('PRAGMA journal_mode = WAL;');
  const botWorkspaces = new BotWorkspaceStore(root);
  return {root, db, botWorkspaces};
}

test(
  'one native writer keeps order while isolated reads and other members progress',
  {timeout: 10000},
  async () => {
    const {root, db, botWorkspaces} = makeEnv('bot-home-fifo-');
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const active = new Promise<void>(resolve => {
      started = resolve;
    });
    const seen: string[] = [];
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw Error('Unexpected model invocation');
        },
      },
      invokeMember: async input => {
        seen.push(
          input.bot.id + '/' + (input.member.providerSessionId ?? 'new'),
        );
        if (seen.length === 1) {
          started();
          await gate;
        }
        return {
          text: 'done',
          modelLabel: 'fixture',
          providerSessionId: 'native-' + input.bot.id,
        };
      },
    });
    try {
      const home = runtime.openHome('pm-analyst');
      const other = runtime.openHome('architect-lead');
      await runtime.sendMessage({
        groupId: home.id,
        text: 'first',
        senderKind: 'bot',
      });
      await active;
      const queued = await runtime.sendMessage({
        groupId: home.id,
        text: 'second',
        senderKind: 'bot',
      });
      const read = await runtime.sendMessage({
        groupId: home.id,
        text: 'inspect independently',
        senderKind: 'bot',
        review: {workspacePath: root, reviewerIds: ['pm-analyst']},
      });
      const independent = await runtime.sendMessage({
        groupId: other.id,
        text: 'inspect',
        senderKind: 'bot',
      });
      await runtime.waitForIdle(independent.message.id);
      const turn = (id: string) => runtime.store.getMessage(id)!.turns[0]!;
      assert.equal(turn(read.message.id).status, 'completed');
      assert.equal(turn(queued.message.id).status, 'queued');
      assert.equal(turn(queued.message.id).startedAt, undefined);
      assert.ok(turn(queued.message.id).queuedAt);
      assert.equal(
        runtime.store.requireGroup(home.id).members[0]!.providerSessionId,
        undefined,
      );
      release();
      await runtime.waitForIdle();
      assert.deepEqual(seen, [
        'pm-analyst/new',
        'pm-analyst/new',
        'architect-lead/new',
        'pm-analyst/native-pm-analyst',
      ]);
      assert.ok(
        turn(queued.message.id).startedAt! >=
          turn(read.message.id).completedAt!,
      );
    } finally {
      release();
      await runtime.waitForIdle();
      db.close();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test('a copied Bot home continues its local transcript without writing to the original', async () => {
  const {root, db, botWorkspaces} = makeEnv('bot-home-move-');
  const botId = 'pm-analyst';
  try {
    const copy = new BotWorkspaceStore(join(root, 'copy'));
    const open = (workspaces: BotWorkspaceStore) =>
      new BotGroupRuntime({
        db,
        botWorkspaces: workspaces,
        gateway: {
          invokeAgentModel: async () => {
            throw Error('unexpected model invocation');
          },
        },
        invokeMember: async input => {
          mkdirSync(dirname(input.sessionFile), {recursive: true});
          writeFileSync(input.sessionFile, 'turn\n', {flag: 'a'});
          return {
            text: 'Done',
            modelLabel: 'fixture',
            transcriptPath: input.sessionFile,
          };
        },
      });
    const original = open(botWorkspaces);
    const home = original.openHome(botId);
    await original.sendMessage({groupId: home.id, text: 'First turn'});
    await original.waitForIdle();
    const source = original.openHome(botId).members[0]!.sessionFile!;
    const local = join(
      copy.botDirectory(botId),
      'sessions',
      'home',
      'bot-home-session-pm-analyst.jsonl',
    );
    mkdirSync(dirname(local), {recursive: true});
    writeFileSync(local, readFileSync(source));
    const moved = open(copy);
    await moved.sendMessage({groupId: home.id, text: 'Second turn'});
    await moved.waitForIdle();
    assert.equal(readFileSync(source, 'utf8'), 'turn\n');
    assert.equal(readFileSync(local, 'utf8'), 'turn\nturn\n');
    assert.equal(moved.openHome(botId).members[0]!.sessionFile, local);
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('each bot home reopens its own native session without joining group membership or handing off mentions', async () => {
  const {root, db, botWorkspaces} = makeEnv('bot-home-chat-');
  try {
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw Error('unexpected model invocation');
        },
      },
      invokeMember: async input => {
        assert.equal(input.sessionId, 'bot-home-session-pm-analyst');
        assert.equal(
          input.sessionFile,
          join(
            botWorkspaces.botDirectory('pm-analyst'),
            'sessions',
            'home',
            'bot-home-session-pm-analyst.jsonl',
          ),
        );
        return {
          text: '@架构与规格 Bot',
          modelLabel: 'fixture',
          providerSessionId: 'native-home-1',
        };
      },
    });
    const home = runtime.openHome('pm-analyst');
    const other = runtime.openHome('architect-lead');
    const group = runtime.createGroup({
      name: 'Design',
      memberBotIds: ['pm-analyst', 'architect-lead'],
    });
    await runtime.sendMessage({
      groupId: home.id,
      text: '@架构与规格 Bot 这是一条私聊',
    });
    await runtime.waitForIdle();
    assert.equal(
      runtime.openHome('pm-analyst').members[0]?.providerSessionId,
      'native-home-1',
    );
    assert.deepEqual(
      runtime.listGroups().map(g => g.id),
      [group.id],
    );
    assert.equal(runtime.listMessages(other.id).length, 0);
    assert.equal(runtime.listMessages(group.id).length, 0);
    assert.equal(runtime.listMessages(home.id).length, 1);
    assert.throws(() =>
      runtime.updateGroup(home.id, {
        memberBotIds: ['pm-analyst', 'architect-lead'],
      }),
    );
    await assert.rejects(runtime.deleteGroup(home.id));
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('switching CLI in a bot home restores the native session belonging to each CLI', async () => {
  const {root, db, botWorkspaces} = makeEnv('bot-home-model-');
  try {
    const calls: string[][] = [];
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw Error('unexpected gateway call');
        },
      },
      invokeMember: async input => {
        calls.push([
          input.bot.primaryCli,
          input.bot.model,
          input.member.providerSessionId ?? '',
          input.thinkingLevel ?? '',
        ]);
        return {
          text: 'ok',
          modelLabel: input.bot.model,
          providerSessionId: 'native-' + input.bot.primaryCli,
        };
      },
    });
    const {id} = runtime.openHome('pm-analyst');
    for (const [cliId, model] of [
      ['pi', 'model-a'],
      ['codex', 'model-b'],
      ['pi', 'model-c'],
    ] as const) {
      await runtime.sendMessage({
        groupId: id,
        text: model,
        composerRun: {cliId, model, thinkingLevel: 'low'},
      });
      await runtime.waitForIdle();
    }
    assert.deepEqual(calls, [
      ['pi', 'model-a', '', 'low'],
      ['codex', 'model-b', '', 'low'],
      ['pi', 'model-c', 'native-pi', 'low'],
    ]);
    const sessions = runtime.openHome('pm-analyst').members[0]!.nativeSessions!;
    assert.notEqual(sessions.pi?.sessionFile, sessions.codex?.sessionFile);
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('BotGroup persists isolated member sessions, idempotent send, NO_REPLY quiet turns, and @mention handoff', async () => {
  const {root, db, botWorkspaces} = makeEnv('harnessless-bot-group-');
  try {
    const calls: {botId: string; sessionId: string; prompt: string}[] = [];
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('should use custom invokeMember');
        },
      },
      invokeMember: async input => {
        calls.push({
          botId: input.bot.id,
          sessionId: input.sessionId,
          prompt: input.userPrompt,
        });
        if (input.bot.id === 'pm-analyst') {
          return {
            text: '需求边界已明确，请 @架构与规格 Bot检查接口约束。',
            modelLabel: 'fixture-pm',
          };
        }
        if (input.bot.id === 'architect-lead') {
          return {
            text: 'NO_REPLY',
            modelLabel: 'fixture-arch',
          };
        }
        return {text: 'Done', modelLabel: 'fixture'};
      },
    });

    const group = runtime.createGroup({
      name: 'DiskSentry 需求评审室',
      memberBotIds: ['pm-analyst', 'architect-lead', 'independent-critic'],
      replyMode: 'mentions_only',
    });
    assert.equal(group.members.length, 3);
    for (const m of group.members) {
      assert.equal(m.sessionId, botGroupMemberSessionId(group.id, m.botId));
      assert.equal(isBotGroupMemberSession(m.sessionId), true);
    }

    const first = await runtime.sendMessage({
      groupId: group.id,
      text: '@PM 需求 Bot 帮我看下 DiskSentry 的边界',
      clientMessageId: 'client-msg-1',
    });
    assert.equal(first.deduplicated, false);
    assert.deepEqual(first.wokenBotIds, ['pm-analyst']);

    // Duplicate clientMessageId is idempotent and does not wake again
    const dup = await runtime.sendMessage({
      groupId: group.id,
      text: '@PM 需求 Bot 帮我看下 DiskSentry 的边界',
      clientMessageId: 'client-msg-1',
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.message.id, first.message.id);

    await runtime.waitForIdle();

    // PM spoke -> handed off to architect -> architect returned NO_REPLY (quiet, no further handoff)
    assert.deepEqual(
      calls.map(c => c.botId),
      ['pm-analyst', 'architect-lead'],
    );
    const messages = runtime.listMessages(group.id);
    assert.equal(messages.length, 2);
    assert.deepEqual(messages[0]?.turns[0]?.handedOff, ['architect-lead']);
    assert.equal(messages[1]?.mentioned, true);
    assert.equal(messages[1]?.turns[0]?.quiet, true);
    assert.equal(messages[1]?.turns[0]?.reply, null);

    // Replaying handOffMentions on an already handedOff turn wakes no one
    const replayed = await runtime.handOffMentions(
      group.id,
      messages[0]!.id,
      messages[0]!.turns[0]!.operationId,
      '请 @审校 Bot 也看看',
    );
    assert.deepEqual(replayed, []);
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('BotGroup enforces MAX_GROUP_HANDOFF_DEPTH fuse, human Stop fence, and startup crash recovery', async () => {
  const {root, db, botWorkspaces} = makeEnv('harnessless-bot-group-guard-');
  try {
    // 1. Infinite ping-pong between two bots stops cleanly at MAX_GROUP_HANDOFF_DEPTH
    let pingCount = 0;
    const pingRuntime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('unused');
        },
      },
      invokeMember: async input => {
        pingCount += 1;
        if (input.bot.id === 'pm-analyst') {
          return {text: '请 @架构与规格 Bot 继续', modelLabel: 'fixture'};
        }
        return {text: '请 @PM 需求 Bot 继续', modelLabel: 'fixture'};
      },
    });
    const loopGroup = pingRuntime.createGroup({
      name: 'Loop Fuse Room',
      memberBotIds: ['pm-analyst', 'architect-lead'],
      replyMode: 'mentions_only',
    });
    await pingRuntime.sendMessage({
      groupId: loopGroup.id,
      text: '@PM 需求 Bot start',
    });
    await pingRuntime.waitForIdle();
    assert.equal(pingCount, MAX_GROUP_HANDOFF_DEPTH + 1);
    const loopMsgs = pingRuntime.listMessages(loopGroup.id);
    assert.equal(loopMsgs.at(-1)?.author.kind, 'system');
    assert.match(loopMsgs.at(-1)?.text ?? '', /上限/);

    // 2. Human Stop aborts in-flight turn and blocks late handoff + recovery
    let releaseTurn!: () => void;
    const turnStarted = new Promise<void>(resolve => {
      releaseTurn = resolve;
    });
    let abortedSeen = false;
    const stopRuntime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('unused');
        },
      },
      invokeMember: async input => {
        releaseTurn();
        await new Promise<void>(resolve => {
          if (input.signal.aborted) {
            abortedSeen = true;
            resolve();
            return;
          }
          input.signal.addEventListener(
            'abort',
            () => {
              abortedSeen = true;
              resolve();
            },
            {once: true},
          );
        });
        return {text: '请 @架构与规格 Bot 跟进', modelLabel: 'fixture'};
      },
    });
    const stopGroup = stopRuntime.createGroup({
      name: 'Stop Fence Room',
      memberBotIds: ['pm-analyst', 'architect-lead'],
      replyMode: 'mentions_only',
    });
    const sent = await stopRuntime.sendMessage({
      groupId: stopGroup.id,
      text: '@PM 需求 Bot run slow check',
    });
    await turnStarted;
    const waiting = stopRuntime.waitForMessageTurns(sent.message.id);
    const defer = () =>
      stopRuntime.waitForMessageTurns(sent.message.id, 5, () => ({
        handle: 'bot:chief-supervisor',
      }));
    const guard = setTimeout(() => {}, 2000);
    try {
      assert.deepEqual(await defer(), []);
      await assert.rejects(defer(), /Timed out/);
    } finally {
      clearTimeout(guard);
    }
    const stopped = await stopRuntime.stopGroup(stopGroup.id);
    assert.equal((await waiting)[0]?.status, 'stopped');
    assert.equal(
      (await stopRuntime.waitForMessageTurns(sent.message.id))[0]?.status,
      'stopped',
    );
    assert.equal(stopped.stoppedOperationIds.length, 1);
    await stopRuntime.waitForIdle();
    assert.equal(abortedSeen, true);

    // Late handoff after Stop must be blocked by stoppedThroughSequence
    const lateTargets = await stopRuntime.handOffMentions(
      stopGroup.id,
      sent.message.id,
      sent.message.turns[0]!.operationId,
      '请 @架构与规格 Bot 跟进',
    );
    assert.deepEqual(lateTargets, []);

    // 3. Startup recovery converts crashed running ops to interrupted without replaying
    const crashOpId = 'gop-crashed-1';
    const crashMsg = stopRuntime.store.appendMessageWithPending({
      groupId: stopGroup.id,
      author: {kind: 'owner', name: 'You'},
      text: 'before crash',
      turns: [
        {
          operationId: crashOpId,
          botId: 'pm-analyst',
          botName: 'PM 需求 Bot',
          avatar: null,
          avatarColor: null,
          avatarOutfit: null,
          modelLabel: 'fixture',
          sessionId: botGroupMemberSessionId(stopGroup.id, 'pm-analyst'),
          status: 'queued',
          reply: null,
          startedAt: new Date().toISOString(),
        },
      ],
      pendingContexts: new Map([[crashOpId, 'ctx']]),
    });
    stopRuntime.store.markOperationRunning(crashOpId);
    const waitingForCrash = stopRuntime.waitForMessageTurns(
      crashMsg.message.id,
    );
    const recovered = stopRuntime.recoverOnStartup();
    assert.equal((await waitingForCrash)[0]?.status, 'interrupted');
    assert.equal(
      (await stopRuntime.waitForMessageTurns(crashMsg.message.id))[0]?.status,
      'interrupted',
    );
    assert.equal(recovered.interruptedCount, 1);
    const afterCrash = stopRuntime.store.getMessage(crashMsg.message.id);
    assert.equal(afterCrash?.turns[0]?.status, 'interrupted');
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('HTTP /api/v4/bot-groups and /api/v4/bots/sidebar-summary serve live runtime state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessless-bot-group-http-'));
  const runtime = new ForgeRuntime({dataDir: root, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const headers = {
      Authorization: `Bearer ${runtime.httpServer.sessionToken}`,
      'Content-Type': 'application/json',
    };
    const base = runtime.httpServer.apiBaseUrl;

    const createdRes = await fetch(`${base}/api/v4/bot-groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: '架构审校群',
        memberBotIds: ['pm-analyst', 'architect-lead'],
        replyMode: 'mentions_only',
      }),
    });
    assert.equal(createdRes.status, 201);
    const created = (await createdRes.json()) as {
      group: {id: string; revision: number};
    };

    const summaryRes = await fetch(`${base}/api/v4/bots/sidebar-summary`, {
      headers,
    });
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()) as {
      bots: unknown[];
      groups: {groupId: string; name: string}[];
      totals: {totalBots: number; totalGroups: number};
    };
    assert.ok(summary.totals.totalBots >= 2);
    assert.equal(summary.totals.totalGroups, 1);
    assert.equal(summary.groups[0]?.groupId, created.group.id);

    const stalePatch = await fetch(
      `${base}/api/v4/bot-groups/${created.group.id}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({revision: 99, name: 'Stale'}),
      },
    );
    assert.equal(stalePatch.status, 409);
  } finally {
    await runtime.stop();
    rmSync(root, {recursive: true, force: true});
  }
});

test('BotGroup membership revocation aborts in-flight turns, blocks ghost replies/handoffs, rotates rejoined sessionId, and enforces paused-bot revocation', async () => {
  const {root, db, botWorkspaces} = makeEnv('harnessless-bot-group-revoke-');
  try {
    let releaseSlowTurn!: () => void;
    const slowTurnReady = new Promise<void>(resolve => {
      releaseSlowTurn = resolve;
    });
    let enteredSlowTurn!: () => void;
    const enteredPromise = new Promise<void>(resolve => {
      enteredSlowTurn = resolve;
    });
    const invokedBots: string[] = [];

    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('stub');
        },
      },
      invokeMember: async input => {
        invokedBots.push(input.bot.id);
        if (input.bot.id === 'independent-critic') {
          enteredSlowTurn();
          await slowTurnReady;
          // Attempt a late reply with an @mention handoff after revocation
          return {
            text: 'Ghost reply @架构与规格 Bot please act!',
            modelLabel: 'test-model',
          };
        }
        return {text: 'Ack', modelLabel: 'test-model'};
      },
    });

    const group = runtime.createGroup({
      name: 'Revocation Room',
      memberBotIds: ['pm-analyst', 'architect-lead', 'independent-critic'],
      replyMode: 'mentions_only',
    });
    const originalCriticSession = group.members.find(
      m => m.botId === 'independent-critic',
    )!.sessionId;

    // Trigger independent-critic, wait until its turn is in-flight
    await runtime.sendMessage({
      groupId: group.id,
      text: '@独立审校 Bot review this draft',
    });
    await enteredPromise;

    // Remove independent-critic from the group mid-flight!
    const afterRemoval = runtime.updateGroup(group.id, {
      memberBotIds: ['pm-analyst', 'architect-lead'],
    });
    assert.ok(afterRemoval.formerSessionIds.includes(originalCriticSession));

    // Now let the slow model call return its ghost reply
    releaseSlowTurn();
    await runtime.waitForIdle();

    const msgs = runtime.listMessages(group.id);
    const criticTurn = msgs[0]!.turns.find(
      t => t.botId === 'independent-critic',
    );
    assert.equal(criticTurn?.status, 'stopped');
    assert.equal(criticTurn?.reply, null);
    assert.equal(
      invokedBots.includes('architect-lead'),
      false,
      'Ghost reply from removed member must never trigger @mention handoff',
    );

    // Re-adding independent-critic MUST allocate a fresh sessionId distinct from formerSessionIds
    const afterRejoin = runtime.updateGroup(group.id, {
      memberBotIds: ['pm-analyst', 'architect-lead', 'independent-critic'],
    });
    const newCriticSession = afterRejoin.members.find(
      m => m.botId === 'independent-critic',
    )!.sessionId;
    assert.notEqual(newCriticSession, originalCriticSession);
    assert.equal(
      afterRejoin.formerSessionIds.includes(newCriticSession),
      false,
    );

    // Pausing a bot and calling revokeBotAcrossGroups prevents future delivery
    botWorkspaces.update('pm-analyst', {status: 'paused'});
    runtime.revokeBotAcrossGroups('pm-analyst');
    const pausedSend = await runtime.sendMessage({
      groupId: group.id,
      text: '@PM 需求 Bot are you awake?',
    });
    await runtime.waitForIdle();
    assert.equal(pausedSend.wokenBotIds.includes('pm-analyst'), false);
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('BotGroupRuntime defaultInvokeMember routes live CLI/model/cwd and respects offline deterministic toggle', async () => {
  const {root, db, botWorkspaces} = makeEnv('harnessless-bot-group-live-cfg-');
  const prevOffline = process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'];
  try {
    const calls: Array<Record<string, unknown>> = [];
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async input => {
          calls.push(input as unknown as Record<string, unknown>);
          return {
            mode: 'live-cli' as const,
            providerName: 'pi',
            text: '[ADVISORY] [spec.md] Verified live routing',
            modelLabel: `${input.cliOverride ?? 'pi'} · ${input.modelOverride ?? 'default'}`,
            providerSessionId: 'prov-sess-critic-1',
            transcriptPath: input.sessionFile,
            toolTraces: [
              {
                toolName: 'bash',
                summary: 'git status --short',
                shell: {
                  command: 'git status --short',
                  exitCode: 0,
                  output: '',
                },
                ok: true,
              },
            ],
          };
        },
      },
    });

    botWorkspaces.update('independent-critic', {
      primaryCli: 'pi',
      model: 'opencode-go/deepseek-v4.1-flash',
      status: 'enabled',
    });

    const group = runtime.createGroup({
      name: 'Live Routing Room',
      memberBotIds: ['independent-critic', 'architect-lead'],
      replyMode: 'mentions_only',
      projectPath: root,
    });

    delete process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'];
    await runtime.sendMessage({
      groupId: group.id,
      text: '@独立审校 Bot verify live config',
    });
    await runtime.waitForIdle();

    assert.equal(calls.length, 1);
    assert.equal(calls[0]!['allowCli'], true);
    assert.equal(calls[0]!['toolFree'], false);
    assert.equal(calls[0]!['enableTools'], true);
    assert.equal(calls[0]!['toolsOverride'], 'read,bash');
    assert.equal(calls[0]!['persistSession'], true);
    assert.match(
      String(calls[0]!['sessionFile'] ?? ''),
      /sessions[\\/]groups[\\/]bot-group-member-/,
    );
    assert.ok(calls[0]!['signal']);
    assert.equal(calls[0]!['cliOverride'], 'pi');
    assert.equal(calls[0]!['modelOverride'], 'opencode-go/deepseek-v4.1-flash');
    assert.equal(calls[0]!['cwd'], root);

    // Second turn in the same room reuses persistent sessionFile & providerSessionId and preserves toolTraces
    await runtime.sendMessage({
      groupId: group.id,
      text: '@独立审校 Bot second check',
    });
    await runtime.waitForIdle();
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!['sessionFile'], calls[0]!['sessionFile']);
    assert.equal(calls[1]!['resumeSessionId'], 'prov-sess-critic-1');
    const persistedMsgs = runtime.listMessages(group.id);
    assert.equal(
      persistedMsgs[0]?.turns[0]?.toolTraces?.[0]?.command,
      'git status --short',
    );

    process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] = '1';
    await runtime.sendMessage({
      groupId: group.id,
      text: '@独立审校 Bot verify offline config',
    });
    await runtime.waitForIdle();

    assert.equal(calls.length, 3);
    assert.equal(calls[2]!['allowCli'], false);
    assert.equal(calls[2]!['enableTools'], false);
  } finally {
    if (prevOffline === undefined) {
      delete process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'];
    } else {
      process.env['HARNESSLESS_OFFLINE_DETERMINISTIC'] = prevOffline;
    }
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('BotGroup caps multi-bot exponential handoff fan-out at MAX_GROUP_HANDOFFS_PER_ROOT and bounds concurrent turns', async () => {
  const {root, db, botWorkspaces} = makeEnv('harnessless-bot-group-fanout-');
  try {
    let activeNow = 0;
    let maxObservedConcurrency = 0;
    let totalInvocations = 0;

    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('stub');
        },
      },
      invokeMember: async () => {
        totalInvocations += 1;
        activeNow += 1;
        maxObservedConcurrency = Math.max(maxObservedConcurrency, activeNow);
        await new Promise(r => setTimeout(r, 15));
        activeNow -= 1;
        // Every bot aggressively @mentions all 3 other bots — would explode exponentially without root budget!
        return {
          text: 'Syncing @PM 需求 Bot @架构与规格 Bot @独立审校 Bot @QA 验收 Bot',
          modelLabel: 'fixture',
        };
      },
    });

    const group = runtime.createGroup({
      name: '4-Bot Fanout Cap Room',
      memberBotIds: [
        'pm-analyst',
        'architect-lead',
        'independent-critic',
        'qa-visual-verifier',
      ],
      replyMode: 'mentions_only',
    });

    await runtime.sendMessage({
      groupId: group.id,
      text: '@PM 需求 Bot @架构与规格 Bot kick off review',
    });
    await runtime.waitForIdle();

    const msgs = runtime.listMessages(group.id);
    const botHandoffMsgs = msgs.filter(
      m => m.handoffDepth > 0 && m.author.kind === 'bot',
    );
    const capSystemMsgs = msgs.filter(m => m.author.kind === 'system');

    assert.equal(
      botHandoffMsgs.length,
      MAX_GROUP_HANDOFFS_PER_ROOT,
      `Expected handoffs capped at ${MAX_GROUP_HANDOFFS_PER_ROOT}, got ${botHandoffMsgs.length}`,
    );
    assert.equal(
      totalInvocations,
      2 + MAX_GROUP_HANDOFFS_PER_ROOT,
      'Total invocations must equal initial 2 wakes + MAX_GROUP_HANDOFFS_PER_ROOT',
    );
    assert.equal(
      capSystemMsgs.length,
      1,
      'Must emit at most one deduplicated cap notice per root request',
    );
    const rootMessage = msgs[0]!;
    const source = rootMessage.turns[0]!;
    runtime.store.transaction(() => {
      for (let index = 0; index < 205; index++) {
        runtime.store.appendMessageWithPending({
          groupId: group.id,
          author: {kind: 'owner', name: 'You'},
          text: 'unrelated',
          turns: [],
          pendingContexts: new Map(),
        });
      }
    });
    const delayed = runtime.store.appendMessageWithPending({
      groupId: group.id,
      rootRequestId: rootMessage.id,
      rootSequence: rootMessage.sequence,
      author: {kind: 'owner', name: 'You'},
      text: 'late reply',
      turns: [{...source, operationId: 'late-operation', handedOff: undefined}],
      pendingContexts: new Map(),
    });
    const targets = await runtime.handOffMentions(
      group.id,
      delayed.message.id,
      'late-operation',
      '@independent-critic review',
    );
    await runtime.waitForIdle();
    assert.deepEqual(targets, []);
    assert.ok(
      maxObservedConcurrency <= MAX_GROUP_CONCURRENT_TURNS,
      `Concurrency ${maxObservedConcurrency} exceeded cap ${MAX_GROUP_CONCURRENT_TURNS}`,
    );
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('BotGroup keeps out-of-band protocolPrompt out of visible message text and rewinds atomically', async () => {
  const {root, db, botWorkspaces} = makeEnv(
    'harnessless-bot-group-oob-rewind-',
  );
  try {
    const observedPrompts: string[] = [];
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('stub');
        },
      },
      invokeMember: async input => {
        observedPrompts.push(input.userPrompt);
        return {text: 'Checked.', modelLabel: 'test-model'};
      },
    });
    const group = runtime.createGroup({
      name: 'Protocol & Rewind Room',
      memberBotIds: ['pm-analyst', 'architect-lead'],
      replyMode: 'mentions_only',
    });

    const first = await runtime.sendMessage({
      groupId: group.id,
      text: '@PM 需求 Bot 审阅首页导出需求',
      protocolPrompt: '## Critique Protocol (Strict)\nUse [BLOCKING] prefix.',
    });
    await runtime.waitForIdle();
    assert.equal(first.message.text.includes('Critique Protocol'), false);
    assert.equal(
      observedPrompts.some(p => p.includes('Critique Protocol (Strict)')),
      true,
    );

    const second = await runtime.sendMessage({
      groupId: group.id,
      text: '@架构与规格 Bot 第二轮问题',
    });
    await runtime.waitForIdle();
    assert.equal(runtime.listMessages(group.id).length, 2);

    const rewound = await runtime.rewindGroup(group.id, second.message.id);
    assert.equal(rewound.removedCount, 1);
    assert.equal(rewound.removedText, '@架构与规格 Bot 第二轮问题');
    assert.equal(runtime.listMessages(group.id).length, 1);
    assert.equal(runtime.listMessages(group.id)[0]?.id, first.message.id);
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('project chats inherit only their own history and exclude global work', async () => {
  const {root, db, botWorkspaces} = makeEnv('bot-group-scope-');
  try {
    const projectA = join(root, 'a');
    const projectB = join(root, 'b');
    mkdirSync(projectA);
    mkdirSync(projectB);
    const prompts = new Map<string, string>();
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      getBotActiveWorkSummary: () => 'global-work',
      gateway: {
        invokeAgentModel: async () => {
          throw Error('unexpected model invocation');
        },
      },
      invokeMember: async input => {
        prompts.set(input.group.id, input.systemPrompt);
        return {text: 'Ready', modelLabel: 'fixture'};
      },
    });
    const pm = 'pm-analyst';
    botWorkspaces.getBridge().createItem({botId: pm, title: 'global-item'});
    const globalHome = runtime.openHome(pm);
    const scoped = runtime.openHome(pm, projectA);
    await runtime.sendMessage({groupId: globalHome.id, text: 'global-only'});
    await runtime.sendMessage({groupId: scoped.id, text: 'project-A-only'});
    await runtime.waitForIdle();
    assert.match(prompts.get(globalHome.id)!, /global-work/);
    assert.match(prompts.get(globalHome.id)!, /global-item/);
    assert.doesNotMatch(prompts.get(scoped.id)!, /global-work|global-item/);

    const group = {name: 'Planning', memberBotIds: [pm, 'architect-lead']};
    const fresh = runtime.createGroup({...group, projectPath: projectB});
    const same = runtime.createGroup({...group, projectPath: projectA});
    const unbound = runtime.createGroup(group);
    for (const room of [fresh, same, unbound]) {
      await runtime.sendMessage({groupId: room.id, text: '@pm-analyst review'});
    }
    await runtime.waitForIdle();
    assert.doesNotMatch(
      prompts.get(fresh.id)!,
      /global-item|global-only|project-A-only/,
    );
    assert.match(prompts.get(same.id)!, /project-A-only/);
    assert.doesNotMatch(prompts.get(same.id)!, /global-item|global-only/);
    assert.match(prompts.get(unbound.id)!, /global-only/);
    assert.throws(
      () => runtime.updateGroup(fresh.id, {projectPath: projectA}),
      {code: 'CONFLICT'},
    );
    assert.equal(runtime.getGroup(fresh.id).projectPath, projectB);
  } finally {
    botWorkspaces.close();
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('BotGroup forks each member from its project-home native Pi session without mutating the home transcript', async () => {
  const {root, db, botWorkspaces} = makeEnv('bot-group-home-fork-');
  const projectDir = join(root, 'repo-demo');
  mkdirSync(projectDir, {recursive: true});
  try {
    const observedFiles: Record<string, string> = {};
    const observedSysPrompts: Record<string, string> = {};
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw Error('unexpected model invocation');
        },
      } as never,
      invokeMember: async input => {
        observedFiles[input.bot.id] = input.sessionFile;
        observedSysPrompts[input.bot.id] = input.systemPrompt;
        return {
          text: `${input.bot.name} discussion reply`,
          modelLabel: 'pi · test-model',
          transcriptPath: input.sessionFile,
          providerSessionId: input.member.providerSessionId,
        };
      },
    });

    // 1. Seed project-scoped home rooms & write realistic Pi native JSONL transcripts
    const pmHome = runtime.openHome('pm-analyst', projectDir);
    const archHome = runtime.openHome('architect-lead', projectDir);
    const pmHomeSessionFile = join(
      botWorkspaces.botDirectory('pm-analyst'),
      'sessions',
      'home',
      `${pmHome.members[0]!.sessionId}.jsonl`,
    );
    mkdirSync(dirname(pmHomeSessionFile), {recursive: true});
    const piHomeContent =
      [
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'pm-home-native-orig',
          timestamp: '2026-12-09T01:00:00Z',
          cwd: projectDir,
        }),
        JSON.stringify({
          type: 'message',
          id: 'm1',
          parentId: null,
          message: {role: 'user', content: 'Inspect checklist.md thoroughly'},
        }),
        JSON.stringify({
          type: 'message',
          id: 'm2',
          parentId: 'm1',
          message: {
            role: 'assistant',
            content: 'Found 3 P0 checklist findings from deep codebase scan.',
          },
        }),
      ].join('\n') + '\n';
    writeFileSync(pmHomeSessionFile, piHomeContent, 'utf8');

    // Architect has a completed home turn without a native JSONL file (tests summary fallback)
    await runtime.sendMessage({
      groupId: archHome.id,
      text: 'Analyze schema keys in checklist.md',
    });
    await runtime.waitForIdle();
    assert.ok(archHome.id);

    // 2. Create discussion group for the same project -> must fork PM's Pi JSONL natively
    const group = runtime.createGroup({
      name: '需求评审组',
      memberBotIds: ['pm-analyst', 'architect-lead'],
      replyMode: 'all',
      projectPath: projectDir,
    });
    const pmMember = group.members.find(m => m.botId === 'pm-analyst');
    assert.ok(pmMember?.sessionFile);
    assert.notEqual(pmMember?.sessionFile, pmHomeSessionFile);
    assert.equal(existsSync(pmMember!.sessionFile!), true);
    assert.ok(pmMember?.providerSessionId);
    assert.notEqual(pmMember?.providerSessionId, 'pm-home-native-orig');
    assert.throws(() => runtime.updateGroup(group.id, {projectPath: ''}), {
      code: 'CONFLICT',
    });

    const forkedLines = readFileSync(pmMember!.sessionFile!, 'utf8')
      .trim()
      .split('\n')
      .map(l => JSON.parse(l) as Record<string, unknown>);
    assert.equal(forkedLines.length, 3);
    assert.equal(forkedLines[0]!['parentSession'], pmHomeSessionFile);
    assert.equal(forkedLines[0]!['id'], pmMember!.providerSessionId);
    assert.match(JSON.stringify(forkedLines[2]), /3 P0 checklist findings/);

    // Original home JSONL must remain byte-for-byte identical
    assert.equal(readFileSync(pmHomeSessionFile, 'utf8'), piHomeContent);

    // 3. Send round 1 in group -> PM runs on the forked group session file, Architect gets fallback digest
    await runtime.sendMessage({
      groupId: group.id,
      text: '@everyone Round 1 sync',
    });
    await runtime.waitForIdle();
    assert.equal(observedFiles['pm-analyst'], pmMember!.sessionFile);
    assert.equal(readFileSync(pmHomeSessionFile, 'utf8'), piHomeContent);
    assert.match(
      observedSysPrompts['architect-lead'] ?? '',
      /<prior_project_home_context>[\s\S]*Analyze schema keys/,
    );
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('a manual retry preserves its original input and stop fence while superseding partial output', async () => {
  const {root, db, botWorkspaces} = makeEnv('bot-retry-');
  try {
    const prompts: string[] = [];
    const runtime = new BotGroupRuntime({
      db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw Error('unexpected gateway');
        },
      },
      invokeMember: async input => {
        prompts.push(input.userPrompt);
        return {
          text: 'partial @architect-lead',
          error: 'interrupted',
          modelLabel: 'fixture',
          durationMs: 123,
          toolTraces: [{toolName: 'read', ok: true, summary: 'file'}],
        };
      },
    });
    const group = runtime.createGroup({
      name: 'Review',
      memberBotIds: ['pm-analyst', 'architect-lead'],
    });
    const input = {
      groupId: group.id,
      text: '@pm-analyst review',
      clientMessageId: 'review-1',
      protocolPrompt: 'Review this snapshot',
      composerRun: {cliId: 'pi' as const, model: 'fixture'},
    };
    const first = await runtime.sendMessage(input);
    await runtime.waitForIdle();
    await assert.rejects(
      runtime.sendMessage({...input, threadId: 'other'}),
      /different message/,
    );
    assert.equal(prompts.length, 1);
    const saved = runtime.store.getMessage(first.message.id)!.turns[0]!;
    assert.equal(saved.status, 'failed');
    assert.equal(saved.reply, 'partial @architect-lead');
    await runtime.sendMessage({groupId: group.id, text: 'unaddressed'});
    const stopped = await runtime.stopGroup(group.id);
    const queued = runtime.store.requeueOperationForRetry(
      group.id,
      saved.operationId,
      {composerRun: {thinkingLevel: 'high'}},
    )!;
    const retried = queued.message.turns[0]!;
    assert.deepEqual(retried.composerRun, {
      cliId: 'pi',
      model: 'fixture',
      thinkingLevel: 'high',
    });
    assert.equal(retried.durationMs, undefined);
    assert.equal(retried.toolTraces, undefined);
    assert.equal(
      runtime.getGroup(group.id).members[0]?.stoppedThroughSequence,
      stopped.stoppedThroughSequence,
    );
    assert.equal(runtime.recoverOnStartup().resumedCount, 1);
    await runtime.waitForIdle();
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1], prompts[0]);
  } finally {
    db.close();
    rmSync(root, {recursive: true, force: true});
  }
});
