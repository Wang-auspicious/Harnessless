import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMissionDocument} from '../../src/renderer/src/components/v4/missionTimelineModel.ts';
import type {SessionPlanView} from '../../src/shared/session-plan-types.ts';
import type {ParsedTasksMdResult} from '../../src/main/orchestration/spec-task-graph.ts';

test('buildMissionDocument merges full multi-phase OpenSpec mission, live tasks.md additions, posts and checkpoints into one unified timeline', () => {
  const sessionPlan: SessionPlanView = {
    sessionId: 'sess-hbh',
    channelId: 'ch-main',
    revision: 2,
    source: 'spec_tasks',
    changeId: 'digital-hbh',
    totalCount: 2,
    completedCount: 1,
    inProgressCount: 1,
    blockedCount: 0,
    failedCount: 0,
    percent: 50,
    updatedAt: '2026-12-22T10:25:00.000Z',
    phases: [
      {
        id: 'S1',
        title: '数据解析与知识图谱',
        order: 0,
        completedCount: 1,
        totalCount: 2,
        tasks: [
          {
            id: '1.1.1',
            code: '1.1.1',
            title: '原始文献分层与清洗',
            phaseId: 'S1',
            phaseTitle: '数据解析与知识图谱',
            status: 'completed',
            description: '完成无 BOM UTF-8 导出与五级来源切分。',
            localReceipt: '5180/5180 事件对齐，0 年份倒挂',
            updatedAt: '2026-12-22T10:12:00.000Z',
          },
          {
            id: '1.2.1',
            code: '1.2.1',
            title: '交互原型与视觉确认',
            phaseId: 'S1',
            phaseTitle: '数据解析与知识图谱',
            status: 'in_progress',
            updatedAt: '2026-12-22T10:20:00.000Z',
          },
        ],
      },
    ],
  };

  const parsedTasksMd: ParsedTasksMdResult = {
    stages: [{stageId: 'S1', name: '数据解析与知识图谱'}],
    errors: [],
    tasks: [
      {
        id: '1.1.1',
        title: '原始文献分层与清洗',
        checked: true,
        stageId: 'S1',
        stageName: '数据解析与知识图谱',
        parentId: null,
        deps: [],
        owner: 'core-builder',
        checkpointId: 'CP-DATA-01',
        reqIds: ['REQ-01'],
        lineNumber: 10,
      },
      {
        id: '1.2.1',
        title: '交互原型与视觉确认',
        checked: false,
        stageId: 'S1',
        stageName: '数据解析与知识图谱',
        parentId: null,
        deps: ['1.1.1'],
        owner: 'architect-lead',
        checkpointId: null,
        reqIds: ['REQ-01'],
        lineNumber: 12,
      },
      {
        id: '2.1.1',
        title: '生命舆图全铺渲染与动效实现',
        checked: false,
        stageId: 'S2',
        stageName: '五屏前端实现',
        parentId: null,
        deps: ['1.2.1'],
        owner: 'core-builder',
        checkpointId: null,
        reqIds: ['REQ-02'],
        lineNumber: 16,
      },
    ],
  };

  const doc = buildMissionDocument({
    language: 'zh',
    sessionId: 'sess-hbh',
    projectTitle: '数字黄宾虹',
    workspaceName: 'digital-huangbinhong',
    sessionCreatedAt: '2026-12-22T10:00:00.000Z',
    sessionUpdatedAt: '2026-12-22T10:25:00.000Z',
    sessionPlan,
    parsedTasksMd,
    checkpoints: [
      {
        checkpointId: 'CP-DATA-01',
        label: '原始文献分层与清洗',
        taskId: '1.1.1',
        createdAt: '2026-12-22T10:12:00.000Z',
      },
    ],
    sessionPosts: [
      {
        id: 'post-1',
        sessionId: 'sess-hbh',
        channelId: 'ch-main',
        parentPostId: null,
        authorId: 'independent-reviewer',
        authorName: '独立审校 Bot',
        authorKind: 'agent',
        authorAvatar: '',
        authorColor: '',
        modelLabel: 'codex',
        content: '正交抽样复核通过：生卒年黄金标准召回 96.4%，名胜零误标居住。',
        attachments: [],
        mentions: [],
        reactions: [],
        threadStatus: 'open',
        resolvedBy: null,
        createdAt: '2026-12-22T10:15:00.000Z',
        updatedAt: '2026-12-22T10:15:00.000Z',
      },
    ],
  });

  assert.ok(doc);
  assert.equal(doc.title, '数字黄宾虹');
  assert.equal(doc.properties.status, 'in_progress');
  assert.equal(doc.properties.totalCount, 3);
  assert.equal(doc.properties.completedCount, 1);
  assert.equal(doc.properties.projectLabel, 'digital-huangbinhong');
  assert.equal(doc.isLiveRunning, true);
  assert.ok(doc.liveFooterText.includes('1.2.1'));

  const verbs = doc.activities.map(a => a.verb);
  assert.ok(
    verbs.some(
      v => v.includes('数字黄宾虹') || v.includes('digital-huangbinhong'),
    ),
  );
  assert.ok(verbs.some(v => v.includes('1.1.1') && v.includes('已完成')));
  assert.ok(verbs.some(v => v.includes('2.1.1')));
  assert.ok(verbs.some(v => v.includes('CP-DATA-01')));
  assert.ok(
    doc.activities.some(
      a => a.kind === 'comment' && a.comment?.includes('96.4%'),
    ),
  );
});
