import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildUnifiedTriageList,
  cleanInboxTitle,
  formatInboxBodyForMarkdown,
  humanizeInboxSource,
  isResolvedInBotChat,
  isRoutineWorkerReceipt,
  stripMarkdownToSummary,
} from '../../src/renderer/src/components/v4/triageInboxModel.ts';
import type {SuperAgentAttentionItem} from '../../src/shared/twin-checkpoint-types.ts';
import type {
  InboxItemRecord,
  MessageThreadRecord,
} from '../../src/shared/workspace-suite-types.ts';

test('merges needs_you, inbox records, and cross-entity message threads into one prioritized triage queue', () => {
  const needsYou: SuperAgentAttentionItem[] = [
    {
      id: 'att-1',
      sessionId: 'sess-1',
      workflowTitle: 'Software-factory',
      stage: 'person_blocked',
      impact: 'one_way_door',
      title: 'Approve live deployment check',
      question: 'Worker paused before running real messaging probe',
      options: [],
      recommendedOptionId: 'approve',
      sourceLabel: 'Software-factory',
      createdAt: '2026-12-02T10:00:00.000Z',
    },
  ];
  const inboxItems: InboxItemRecord[] = [
    {
      id: 'in-1',
      sessionId: 'sess-1',
      category: 'reviews',
      severity: 'normal',
      title: 'JSONCrack audit completed',
      body: '35 unit tests passed',
      sourceLabel: 'Review',
      vendorBrand: 'claude-code',
      entityType: 'task',
      entityId: 'task-1',
      read: false,
      resolved: false,
      resolutionNote: null,
      createdAt: '2026-12-02T10:05:00.000Z',
    },
  ];
  const entityThreads: MessageThreadRecord[] = [
    {
      id: 'msg-1',
      sessionId: 'sess-1',
      title: 'Cross-repo schema handoff',
      channelTag: '#architecture',
      workflowLabel: 'Three-repo rerun',
      specLabel: 'spec-v2',
      participants: ['codex', 'claude-code'],
      unreadCount: 2,
      status: 'open',
      lastPreview: 'Updated colorFormat boundary contract',
      updatedAt: '2026-12-02T10:06:00.000Z',
      createdAt: '2026-12-02T09:50:00.000Z',
    },
  ];

  const all = buildUnifiedTriageList({
    superagentItems: needsYou,
    inboxItems,
    entityThreads,
    filter: 'all',
  });
  assert.equal(all.items.length, 3);
  // Needs-you always surfaces at top even if slightly older
  assert.equal(all.items[0]!.kind, 'needs_you');
  assert.equal(all.totalUnreadCount, 4); // 1 needs_you + 1 unread inbox + 2 unread entity msgs
  assert.equal(all.counts.entities, 1);

  const entitiesOnly = buildUnifiedTriageList({
    superagentItems: needsYou,
    inboxItems,
    entityThreads,
    filter: 'entities',
  });
  assert.equal(entitiesOnly.items.length, 1);
  assert.equal(entitiesOnly.items[0]!.kind, 'entity_thread');

  const searchFiltered = buildUnifiedTriageList({
    superagentItems: needsYou,
    inboxItems,
    entityThreads,
    filter: 'all',
    searchQuery: 'schema handoff',
  });
  assert.equal(searchFiltered.items.length, 1);
  assert.equal(searchFiltered.items[0]!.id, 'entity:msg-1');
});

test('sanitizes markdown walls, humanizes opaque thread IDs, and separates routine receipts from pending items', () => {
  const rawBody =
    '# 只读工程复核·问候与身份报告任务 ## 结论 该任务为**纯通信类任务**，在给定工作树内**不产生任何工程变更**。 ## 复核依据（仓库内容） |判断|支持路径|说明|---|---|---|---|';
  const summary = stripMarkdownToSummary(rawBody);
  assert.ok(!summary.includes('##'));
  assert.ok(!summary.includes('**'));
  assert.ok(!summary.includes('|---|'));
  assert.ok(summary.includes('纯通信类任务'));

  const formatted = formatInboxBodyForMarkdown(rawBody);
  assert.ok(formatted.includes('\n\n## 结论'));

  assert.equal(
    cleanInboxTitle('工作者回执 · architect-lead 问候线程 1/3'),
    'architect-lead 问候线程 1/3',
  );
  assert.equal(
    cleanInboxTitle('需要复核 · 实验室器材借还 CLI：需求、实现与验收'),
    '实验室器材借还 CLI：需求、实现与验收',
  );

  const humanizedFromThread = humanizeInboxSource(
    {
      sourceLabel: 'chief-2fe06faacf12',
      sessionId: 'sess-loan',
      category: 'ci_tests',
    },
    {
      liveThreads: [
        {
          id: 'chief-2fe06faacf12',
          title: '实验室器材借还 CLI',
          repoLabel: 'harnessless-qa-loan',
          workerAgent: '构建 Bot',
        },
      ],
      language: 'zh',
    },
  );
  assert.equal(humanizedFromThread, 'harnessless-qa-loan');

  const humanizedFallback = humanizeInboxSource(
    {
      sourceLabel: 'chief-70a4e1267e99',
      sessionId: null,
      category: 'reviews',
    },
    {language: 'zh'},
  );
  assert.equal(humanizedFallback, '编排线程');

  const routineItem: InboxItemRecord = {
    id: 'delivery-chief-1',
    sessionId: 'sess-1',
    category: 'reviews',
    severity: 'normal',
    title: '工作者回执 · architect-lead 问候线程 1/3',
    body: rawBody,
    sourceLabel: 'chief-70a4e1267e99',
    vendorBrand: 'pi',
    entityType: 'task',
    entityId: 'task-1',
    read: false,
    resolved: false,
    resolutionNote: null,
    createdAt: '2026-12-01T10:00:00.000Z',
  };
  const failedItem: InboxItemRecord = {
    id: 'inbox-chief-2',
    sessionId: 'sess-loan',
    category: 'ci_tests',
    severity: 'high',
    title: '需要复核 · 实验室器材借还 CLI：需求、实现与验收',
    body: '线程报告执行失败。',
    sourceLabel: 'chief-2fe06faacf12',
    vendorBrand: 'pi',
    entityType: 'task',
    entityId: 'task-2',
    read: false,
    resolved: false,
    resolutionNote: null,
    createdAt: '2026-12-02T15:11:00.000Z',
  };
  const botHandledItem: InboxItemRecord = {
    ...failedItem,
    id: 'inbox-bot-done',
    read: true,
    resolved: true,
    resolutionNote: '已在 Bot 主对话处理 · 批准继续',
  };

  assert.equal(isRoutineWorkerReceipt(routineItem), true);
  assert.equal(isRoutineWorkerReceipt(failedItem), false);
  assert.equal(isResolvedInBotChat(botHandledItem), true);

  const pendingOnly = buildUnifiedTriageList({
    superagentItems: [],
    inboxItems: [routineItem, failedItem, botHandledItem],
    entityThreads: [],
    filter: 'pending',
  });
  assert.deepEqual(
    pendingOnly.items.map(i => i.id),
    ['inbox:inbox-chief-2'],
  );

  const doneOnly = buildUnifiedTriageList({
    superagentItems: [],
    inboxItems: [routineItem, failedItem, botHandledItem],
    entityThreads: [],
    filter: 'done',
  });
  assert.deepEqual(
    doneOnly.items.map(i => i.id),
    ['inbox:inbox-bot-done'],
  );
});
