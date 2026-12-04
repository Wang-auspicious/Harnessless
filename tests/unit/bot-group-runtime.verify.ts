import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {
  MAX_GROUP_HANDOFF_DEPTH,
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
    const stopped = await stopRuntime.stopGroup(stopGroup.id);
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
    const recovered = stopRuntime.recoverOnStartup();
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
