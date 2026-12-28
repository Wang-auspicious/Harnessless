import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {BotGroupRuntime} from '../../src/main/bots/bot-group-runtime.ts';
import {BotWorkspaceStore} from '../../src/main/bots/bot-workspace.ts';
import {ForgeStore} from '../../src/main/persistence/database.ts';
import {SessionJournalStore} from '../../src/main/session/session-journal-store.ts';
import {TurnStateMachine} from '../../src/main/session/turn-state-machine.ts';
import {
  botHomeRoomId,
  botRoomSessionId,
  parseBotRoomSessionId,
} from '../../src/shared/bot-group.ts';
import {buildJournalItemKey} from '../../src/shared/session-journal-types.ts';
import type {V4SseEvent} from '../../src/shared/v4-types.ts';
import {projectSessionTimeline} from '../../src/renderer/src/components/session/session-timeline-projection.ts';
import {buildSidebarProjectTree} from '../../src/renderer/src/components/v4/sidebarProjectTree.ts';

test('Bot Home Chat shares SessionJournalStore + TurnStateMachine, injects SOUL/MEMORY/BotItems, and supports atomic retry', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-d6-bot-closure-'));
  const store = new ForgeStore(join(dir, 'forge.sqlite'));
  const botWorkspaces = new BotWorkspaceStore(dir);
  const journalStore = new SessionJournalStore(store);
  const events: V4SseEvent[] = [];
  const turnMachine = new TurnStateMachine({
    store,
    journal: journalStore,
    publish: ev => events.push(ev),
  });

  try {
    const chief = botWorkspaces.get('chief-supervisor');
    botWorkspaces.addMemoryFact(
      chief.id,
      'Always verify build artifacts on Windows before merging.',
    );
    botWorkspaces.getBridge().createItem({
      botId: chief.id,
      title: 'Audit release notes before tagging',
      description: 'Verify changelog entries match merged PRs.',
      status: 'needs_you',
      priority: 'high',
    });

    let callIndex = 0;
    const capturedPrompts: string[] = [];
    const runtime = new BotGroupRuntime({
      db: store.db,
      botWorkspaces,
      gateway: {
        invokeAgentModel: async () => {
          throw new Error('should use custom invokeMember in unit test');
        },
      },
      journalStore,
      turnMachine,
      publish: ev => events.push(ev as V4SseEvent),
      invokeMember: async input => {
        callIndex += 1;
        capturedPrompts.push(input.systemPrompt);
        if (callIndex === 1) {
          return {
            text: '',
            modelLabel: 'pi · hy4flash',
            error: 'upstream 503 transient failure',
          };
        }
        input.onStream?.({
          liveThinking: 'Checking memory facts and open items…',
        });
        input.onStream?.({
          liveText: 'Verified memory and release-notes item.',
        });
        return {
          text: 'Verified memory and release-notes item.',
          thinking: 'Checking memory facts and open items…',
          toolTraces: [
            {
              toolName: 'read',
              summary: 'MEMORY.md',
              ok: true,
            },
          ],
          modelLabel: 'pi · hy4flash',
        };
      },
    });

    const homeRoom = runtime.openHome(chief.id);
    assert.equal(homeRoom.id, botHomeRoomId(chief.id));
    const roomSession = botRoomSessionId(homeRoom.id);
    assert.equal(parseBotRoomSessionId(roomSession), homeRoom.id);

    const sent = await runtime.sendMessage({
      groupId: homeRoom.id,
      text: 'Check my open items and memory.',
    });
    await runtime.waitForIdle();

    // Verify SOUL.md + MEMORY.md + Active BotItems were injected into the system prompt.
    assert.ok(capturedPrompts[0]?.includes('## Identity (SOUL.md)'));
    assert.ok(capturedPrompts[0]?.includes('## Persistent Memory (MEMORY.md)'));
    assert.ok(
      capturedPrompts[0]?.includes(
        'Always verify build artifacts on Windows before merging.',
      ),
    );
    assert.ok(capturedPrompts[0]?.includes('## Active Bot Items'));
    assert.ok(
      capturedPrompts[0]?.includes('Audit release notes before tagging'),
    );

    // First attempt failed -> turn state is 'failed' and journal has turn_error.
    const operationId = sent.message.turns[0]!.operationId;
    const failedTurn = journalStore.getTurn(operationId);
    assert.equal(failedTurn?.state, 'failed');
    assert.equal(failedTurn?.attemptId, 1);

    // Atomic retry supersedes attempt 1 and completes attempt 2 cleanly.
    const retried = await runtime.retryTurn(homeRoom.id, operationId);
    assert.equal(retried.ok, true);
    assert.equal(retried.attemptId, 2);
    await runtime.waitForIdle();

    const finalTurn = journalStore.getTurn(operationId);
    assert.equal(finalTurn?.state, 'completed');
    assert.equal(finalTurn?.attemptId, 2);

    await assert.rejects(
      runtime.retryTurn(homeRoom.id, operationId),
      /already completed/,
    );
    const saved = runtime.store.getMessage(sent.message.id)?.turns[0];
    assert.equal(saved?.status, 'completed');
    assert.equal(saved?.reply, 'Verified memory and release-notes item.');
    assert.equal(runtime.recoverOnStartup().resumedCount, 0);

    const activeEntries = journalStore.listTimeline(roomSession, 'main');
    const kinds = activeEntries.map(e => e.kind);
    assert.ok(kinds.includes('user_message'));
    assert.ok(kinds.includes('thinking'));
    assert.ok(kinds.includes('tool_call'));
    assert.ok(kinds.includes('assistant_text'));
    assert.ok(kinds.includes('turn_completed'));
    assert.ok(
      !kinds.includes('turn_error'),
      'Superseded failure notice must not appear in active timeline',
    );
    for (let i = 1; i < activeEntries.length; i += 1) {
      assert.ok(activeEntries[i]!.seq > activeEntries[i - 1]!.seq);
    }

    const blocks = projectSessionTimeline({
      entries: activeEntries,
      activeTurn: null,
      latestTurn: finalTurn,
      language: 'zh-CN',
    });
    assert.ok(blocks.some(b => b.kind === 'user_message'));
    assert.ok(blocks.some(b => b.kind === 'thinking'));
    assert.ok(blocks.some(b => b.kind === 'tool_batch'));
    assert.ok(blocks.some(b => b.kind === 'assistant_text'));
    assert.ok(events.some(e => e.type === 'session.journal.superseded'));
  } finally {
    botWorkspaces.close();
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Decision prompt resolves in SessionJournalStore and projects resolved state onto timeline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-d6-decision-'));
  const store = new ForgeStore(join(dir, 'forge.sqlite'));
  const journalStore = new SessionJournalStore(store);

  try {
    const entry = journalStore.upsertStreamItem({
      sessionId: 'sess-dec-1',
      channelId: 'ch-main',
      turnId: 'turn-1',
      attemptId: 1,
      kind: 'decision_prompt',
      itemKey: buildJournalItemKey('decision_prompt', 'call-1'),
      status: 'pending',
      payload: {
        question: 'Choose deployment mode',
        summary: 'Applies to release pipeline.',
        options: [
          {id: 'opt-a', label: 'Canary rollout', recommended: true},
          {id: 'opt-b', label: 'Direct rollout'},
        ],
      },
    });

    const resolved = journalStore.resolveDecisionEntry(
      'sess-dec-1',
      entry.entryId,
      {
        optionId: 'opt-a',
        label: 'Canary rollout',
        rationale: 'Safer rollback boundary',
      },
    );
    assert.ok(resolved);
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.payload['chosenOptionId'], 'opt-a');
    assert.equal(resolved.payload['chosenLabel'], 'Canary rollout');

    const blocks = projectSessionTimeline({
      entries: journalStore.listTimeline('sess-dec-1', 'ch-main'),
      activeTurn: null,
      language: 'en',
    });
    const decisionBlock = blocks.find(b => b.kind === 'decision_prompt');
    assert.ok(decisionBlock && decisionBlock.kind === 'decision_prompt');
    assert.equal(decisionBlock.prompt.status, 'resolved');
    assert.equal(decisionBlock.prompt.chosenLabel, 'Canary rollout');
  } finally {
    store.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Sidebar project tree preserves real child threads under their project without dropping active or done children', () => {
  const now = new Date().toISOString();
  const result = buildSidebarProjectTree({
    sessions: [
      {
        id: 'sess-alpha',
        title: 'Alpha Main Thread',
        repoId: 'repo-alpha',
        repoLabel: 'Alpha',
        workspacePath: 'D:\\work\\alpha',
        sessionKind: 'workspace',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      } as never,
    ],
    liveThreads: [
      {
        threadId: 'th-running-1',
        sessionId: 'sess-alpha',
        title: 'Inspect API boundary',
        status: 'running',
        botId: 'reviewer',
        vendorBrand: 'pi',
        repoId: 'repo-alpha',
        repoLabel: 'Alpha',
        repoPath: 'D:\\work\\alpha',
        source: 'chief',
        createdAt: now,
        updatedAt: now,
      } as never,
      {
        threadId: 'th-done-2',
        sessionId: 'sess-alpha',
        title: 'Verify unit tests',
        status: 'done',
        botId: 'qa',
        vendorBrand: 'pi',
        repoId: 'repo-alpha',
        repoLabel: 'Alpha',
        repoPath: 'D:\\work\\alpha',
        source: 'chief',
        createdAt: now,
        updatedAt: now,
      } as never,
    ],
    activeSessionId: 'sess-alpha',
    catchupOnly: false,
    searchQuery: '',
    language: 'zh-CN',
  });

  assert.equal(result.projects.length, 1);
  const proj = result.projects[0]!;
  assert.equal(proj.folderName, 'alpha');
  assert.equal(proj.activeWorkerCount, 1);
  assert.equal(proj.totalWorkerCount, 1);
  assert.deepEqual(
    proj.sessions[0]!.workerNodes.map(w => w.thread.threadId),
    ['th-running-1'],
  );
  assert.deepEqual(
    proj.sessions[0]!.historyNodes.map(w => w.thread.threadId),
    ['th-done-2'],
  );
  assert.equal(result.allMergedThreads.length, 2);
});
