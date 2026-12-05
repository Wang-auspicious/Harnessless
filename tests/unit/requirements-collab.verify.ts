/**
 * Verification Gate: Model Gateway (Magpie-inspired), Vercel-Board Multi-Actor
 * Channels/Threads/Queues/Schedules, Rich Media & Decision Polls, and
 * Google-Docs Collaborative Design Doc -> Spec IR & Excalidraw Board Compilation.
 */

import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';
import WebSocket from 'ws';
import * as Y from 'yjs';
import {
  applyPrivacyMask,
  restorePrivacyMask,
} from '../../src/main/providers/model-gateway.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';
import type {
  BoardSceneDoc,
  CollabDocSnapshot,
  CollabPostRecord,
  DashboardSummaryPayload,
  GatewaySnapshot,
  ModelProviderRecord,
  RoutingGroupRecord,
  ScheduledTriggerRecord,
  SpecIRContract,
  V4SessionDetail,
} from '../../src/shared/v4-types.ts';

interface JsonResponse<T> {
  readonly status: number;
  readonly body: T;
}

async function apiJson<T>(
  baseUrl: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<JsonResponse<T>> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? {'Content-Type': 'application/json'} : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const parsed = (await res.json()) as T;
  return {status: res.status, body: parsed};
}

describe('Model Gateway, Multi-Actor Channels & Live PRD->Spec Sync', () => {
  it('masks sensitive keys/emails locally and restores them accurately', () => {
    const input =
      'Use sk-secret-abcdef1234567890 and ghp_1234567890abcdef1234 with alice@private-corp.org or qa@example.com.';
    const {maskedText, tokenMap} = applyPrivacyMask(input, {
      enabled: true,
      maskSecrets: true,
      maskEmails: true,
      allowDomains: ['example.com'],
    });
    assert.ok(!maskedText.includes('sk-secret-abcdef1234567890'));
    assert.ok(!maskedText.includes('ghp_1234567890abcdef1234'));
    assert.ok(!maskedText.includes('alice@private-corp.org'));
    assert.ok(maskedText.includes('qa@example.com'));
    const restored = restorePrivacyMask(maskedText, tokenMap);
    assert.equal(restored, input);
  });

  it('exercises Gateway providers, routing strategies, channels, threads, polls, mockups, queues, schedules, and Google-Docs Design Doc->Spec compilation', async t => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-req-collab-data-'));
    const projectDir = mkdtempSync(
      join(tmpdir(), 'harnessless-req-collab-repo-'),
    );
    const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

    try {
      await runtime.start();
      const base = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;

      // 1. Gateway baseline + provider CRUD + key masking
      const gw0 = await apiJson<GatewaySnapshot>(
        base,
        token,
        'GET',
        '/api/v4/gateway',
      );
      assert.equal(gw0.status, 200);
      assert.ok(gw0.body.providers.length >= 4);
      assert.ok(gw0.body.routingGroups.length >= 2);
      assert.ok(gw0.body.profiles.length >= 2);
      assert.ok(gw0.body.agents.length >= 6);
      assert.ok(gw0.body.connectors.length >= 4);

      const upsertProv = await apiJson<{
        readonly provider: ModelProviderRecord;
        readonly gateway: GatewaySnapshot;
      }>(base, token, 'PUT', '/api/v4/providers', {
        id: 'prov-custom-test',
        name: 'Custom Compatible Hub',
        kind: 'openai-compatible',
        baseUrl: 'https://llm.local.invalid/v1',
        newApiKey: 'sk-custom-magpie-key-999999999',
        newKeyLabel: 'Primary Key',
        enabled: true,
      });
      assert.equal(upsertProv.status, 200);
      assert.equal(upsertProv.body.provider.id, 'prov-custom-test');
      assert.equal(upsertProv.body.provider.apiKeys.length, 1);
      assert.ok(
        upsertProv.body.provider.apiKeys[0]!.keyPreview.startsWith('sk-c'),
      );
      assert.equal(
        upsertProv.body.provider.apiKeys[0]!.rawKey,
        undefined,
        'rawKey must never leak in API snapshot',
      );

      // 2. Routing group strategies ('context-tiered' / 'rotate') + profiles + agent bindings + connectors + privacy masking
      const upsertGrp = await apiJson<{
        readonly group: RoutingGroupRecord;
        readonly gateway: GatewaySnapshot;
      }>(base, token, 'PUT', '/api/v4/routing-groups', {
        id: 'grp-custom-ctx',
        name: 'Tiered Context Pool',
        strategy: 'context-tiered',
        targets: [
          {
            id: 'tc-1',
            providerId: 'prov-anthropic',
            modelId: 'claude-sonnet-4-5',
            maxContextK: 200,
          },
          {
            id: 'tc-2',
            providerId: 'prov-gemini',
            modelId: 'gemini-2.5-pro',
            maxContextK: 1000,
          },
        ],
        failoverEnabled: true,
      });
      assert.equal(upsertGrp.status, 200);
      assert.equal(upsertGrp.body.group.strategy, 'context-tiered');

      const activateProf = await apiJson<{readonly gateway: GatewaySnapshot}>(
        base,
        token,
        'POST',
        '/api/v4/profiles/prof-balanced/activate',
        {},
      );
      assert.equal(activateProf.status, 200);
      assert.ok(
        activateProf.body.gateway.profiles.some(
          p => p.id === 'prof-balanced' && p.active,
        ),
      );

      const bindAgent = await apiJson<{readonly gateway: GatewaySnapshot}>(
        base,
        token,
        'PATCH',
        '/api/v4/agents/agent-pm',
        {
          bindingKind: 'routing_group',
          routingGroupId: 'grp-custom-ctx',
        },
      );
      assert.equal(bindAgent.status, 200);
      const boundPm = bindAgent.body.gateway.agents.find(
        a => a.id === 'agent-pm',
      );
      assert.equal(boundPm?.bindingKind, 'routing_group');
      assert.equal(boundPm?.routingGroupId, 'grp-custom-ctx');

      const updConn = await apiJson<{readonly gateway: GatewaySnapshot}>(
        base,
        token,
        'PUT',
        '/api/v4/connectors/conn-slack',
        {
          enabled: true,
          config: {
            webhookUrl: 'https://hooks.slack.com/services/T000/B000/XXX',
            channel: '#harnessless-req',
          },
        },
      );
      assert.equal(updConn.status, 200);
      const slackConn = updConn.body.gateway.connectors.find(
        c => c.id === 'conn-slack',
      );
      assert.equal(slackConn?.enabled, true);

      const updPrivacy = await apiJson<{readonly gateway: GatewaySnapshot}>(
        base,
        token,
        'PUT',
        '/api/v4/privacy-masking',
        {enabled: true, maskSecrets: true, maskEmails: true},
      );
      assert.equal(updPrivacy.status, 200);
      assert.equal(updPrivacy.body.gateway.privacyMasking.enabled, true);

      const delProv = await apiJson<{readonly gateway: GatewaySnapshot}>(
        base,
        token,
        'DELETE',
        '/api/v4/providers/prov-custom-test',
      );
      assert.equal(delProv.status, 200);
      assert.ok(
        !delProv.body.gateway.providers.some(p => p.id === 'prov-custom-test'),
      );

      // 3. Onboard project & verify initial channels + collaborative Design Doc
      const onboarded = await apiJson<V4SessionDetail>(
        base,
        token,
        'POST',
        '/api/v4/onboard-folder',
        {
          folderPath: projectDir,
          title: 'Multi-Tenant Order Gateway',
          mode: 'team',
          executionMode: 'local',
        },
      );
      assert.equal(onboarded.status, 201);
      const sessionId = onboarded.body.session.id;
      assert.ok(
        onboarded.body.channels && onboarded.body.channels.length === 3,
      );
      assert.ok(
        onboarded.body.collabDoc && onboarded.body.collabDoc.blocks.length >= 6,
      );

      const reqChannelId = onboarded.body.channels![0]!.id;

      // 4. Post message mentioning @designer + inline HTML mockup attachment
      const post1 = await apiJson<{
        readonly post: CollabPostRecord;
        readonly spawnedCount: number;
        readonly detail: V4SessionDetail;
      }>(base, token, 'POST', `/api/v4/sessions/${sessionId}/collab/posts`, {
        channelId: reqChannelId,
        content: '@designer 请评审以下审批工作台 HTML 原型，并补充交互反馈',
        attachments: [
          {
            id: 'att-mockup-1',
            kind: 'html_mockup',
            title: 'order-console.html',
            subtitle: 'Initial Draft',
            htmlContent:
              '<div><h1>Order Console</h1><button>Approve</button></div>',
          },
        ],
      });
      assert.equal(post1.status, 201);
      assert.ok(post1.body.spawnedCount >= 1);
      const rootPostId = post1.body.post.id;

      // Edit HTML mockup inline
      const mockupUpd = await apiJson<{
        readonly post: CollabPostRecord;
        readonly detail: V4SessionDetail;
      }>(
        base,
        token,
        'PUT',
        `/api/v4/sessions/${sessionId}/collab/posts/${rootPostId}/mockup`,
        {
          attachmentId: 'att-mockup-1',
          htmlContent:
            '<div><h1>Order Console v2</h1><button>Ship</button></div>',
        },
      );
      assert.equal(mockupUpd.status, 200);
      assert.ok(
        mockupUpd.body.post.attachments[0]!.htmlContent!.includes('Console v2'),
      );

      // Toggle emoji reaction on & off
      const reactOn = await apiJson<{readonly post: CollabPostRecord}>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sessionId}/collab/posts/${rootPostId}/react`,
        {emoji: '👍'},
      );
      assert.equal(reactOn.status, 200);
      assert.equal(
        reactOn.body.post.reactions.find(r => r.emoji === '👍')?.count,
        1,
      );

      // Reply inside thread + resolve + reopen on new reply
      const threadReply1 = await apiJson<{readonly detail: V4SessionDetail}>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sessionId}/collab/posts`,
        {
          channelId: reqChannelId,
          parentPostId: rootPostId,
          content: '@pm 确认已对齐订单状态机字段约束',
        },
      );
      assert.equal(threadReply1.status, 201);
      assert.ok(
        (threadReply1.body.detail.posts ?? []).some(
          p => p.parentPostId === rootPostId,
        ),
      );

      const resolved = await apiJson<{readonly post: CollabPostRecord}>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sessionId}/collab/posts/${rootPostId}/status`,
        {status: 'resolved'},
      );
      assert.equal(resolved.status, 200);
      assert.equal(resolved.body.post.threadStatus, 'resolved');

      // Posting a new reply automatically reopens resolved thread
      const threadReply2 = await apiJson<{
        readonly detail: V4SessionDetail;
      }>(base, token, 'POST', `/api/v4/sessions/${sessionId}/collab/posts`, {
        channelId: reqChannelId,
        parentPostId: rootPostId,
        content: '补充一项超时重放幂等边界',
      });
      assert.equal(threadReply2.status, 201);
      const reopenedRoot = threadReply2.body.detail.posts?.find(
        p => p.id === rootPostId,
      );
      assert.equal(reopenedRoot?.threadStatus, 'open');

      // 5. Run slash commands: /prd, /whiteboard, /mockup, /spec, /schedule
      for (const cmdText of [
        '/prd 增加风控阈值规则：单笔超过 50000 进入双人审批',
        '/whiteboard 绘制风控网关与状态机边界',
        '/mockup 生成审批规则配置页原型',
        '/schedule 每1小时 @pm 检查未关闭评审项',
        '/spec',
      ]) {
        const res = await apiJson<{
          readonly triggeredCommand: string | null;
          readonly detail: V4SessionDetail;
        }>(base, token, 'POST', `/api/v4/sessions/${sessionId}/collab/posts`, {
          channelId: reqChannelId,
          content: cmdText,
        });
        assert.equal(res.status, 201);
        assert.ok(res.body.triggeredCommand !== null);
      }

      // 6. Demo run includes poll attachment; test poll vote updating PRD goals
      const demo = await apiJson<V4SessionDetail>(
        base,
        token,
        'POST',
        '/api/v4/demo-run',
        {mode: 'team'},
      );
      assert.equal(demo.status, 201);
      const demoSid = demo.body.session.id;
      const pollPost = (demo.body.posts ?? []).find(p =>
        p.attachments.some(a => a.kind === 'decision_poll'),
      );
      assert.ok(pollPost, 'demo run should seed a decision_poll post');
      const pollAtt = pollPost.attachments.find(
        a => a.kind === 'decision_poll',
      )!;
      const firstOpt = pollAtt.pollOptions![0]!;
      const voted = await apiJson<{
        readonly post: CollabPostRecord;
        readonly doc: CollabDocSnapshot;
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${demoSid}/collab/posts/${pollPost.id}/poll`,
        {attachmentId: pollAtt.id, optionId: firstOpt.id},
      );
      assert.equal(voted.status, 200);
      assert.equal(voted.body.post.threadStatus, 'resolved');
      assert.ok(
        voted.body.doc.blocks.some(b => b.markdown.includes(firstOpt.label)),
      );

      // 7. Collaborative Design Doc Block Edit -> Line Diffs + Block Comment (@architect) + Compile to Spec & Board
      const targetBlock = demo.body.collabDoc!.blocks.find(
        b => b.sectionKey === 'functional_scope',
      )!;
      const beforeRev = demo.body.collabDoc!.revision;
      const editedBlock = await apiJson<{
        readonly doc: CollabDocSnapshot;
        readonly detail: V4SessionDetail;
      }>(
        base,
        token,
        'PATCH',
        `/api/v4/sessions/${demoSid}/collab/doc/blocks/${targetBlock.id}`,
        {
          markdown: `${targetBlock.markdown}\n- **新增幂等校验引擎**：支持跨多钱包渠道请求签名去重`,
          authorName: '张架构师',
        },
      );
      assert.equal(editedBlock.status, 200);
      assert.ok(editedBlock.body.doc.revision > beforeRev);
      const latestRev = editedBlock.body.doc.revisions[0]!;
      assert.equal(latestRev.authorName, '张架构师');
      assert.ok(latestRev.diffHunks.some(h => h.kind === 'add'));

      const commentPath = `/api/v4/sessions/${demoSid}/collab/doc/blocks/${targetBlock.id}/comment`;
      const unavailable = await apiJson(base, token, 'POST', commentPath, {
        text: '@architect 请核对本文',
      });
      assert.equal(unavailable.status, 503);
      assert.equal(
        runtime.master.collab.getCollabDoc(demoSid).revision,
        editedBlock.body.doc.revision,
      );
      const originalCommentGateway = runtime.master.gateway.invokeAgentModel;
      runtime.master.gateway.invokeAgentModel = async input => {
        assert.equal(input.agentId, 'agent-architect');
        return {
          mode: 'local-deterministic',
          modelLabel: '协作门禁传输夹具',
          providerName: null,
          text:
            editedBlock.body.doc.blocks.find(b => b.id === targetBlock.id)!
              .markdown + '\n- 接口契约包含幂等密钥和重试策略。',
        };
      };
      const commentedBlock = await apiJson<{
        readonly doc: CollabDocSnapshot;
        readonly detail: V4SessionDetail;
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${demoSid}/collab/doc/blocks/${targetBlock.id}/comment`,
        {
          text: '@architect 请确认幂等密钥与重试策略是否写入 Spec 接口边界',
          channelId: demo.body.channels![0]!.id,
        },
      );
      runtime.master.gateway.invokeAgentModel = originalCommentGateway;
      assert.equal(commentedBlock.status, 201);
      const updatedBlock = commentedBlock.body.doc.blocks.find(
        b => b.id === targetBlock.id,
      )!;
      assert.ok(updatedBlock.comments.length >= 1);
      assert.equal(
        commentedBlock.body.doc.revisions[0]!.authorId,
        'agent-architect',
      );
      assert.ok(
        (commentedBlock.body.detail.posts ?? []).some(
          p =>
            p.authorId === 'agent-architect' &&
            p.content.includes(targetBlock.title),
        ),
      );

      const prevSpecRev = commentedBlock.body.detail.specIR.revision;
      const compiled = await apiJson<{
        readonly specIR: SpecIRContract;
        readonly board: BoardSceneDoc;
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${demoSid}/collab/doc/compile-spec`,
        {},
      );
      assert.equal(compiled.status, 200);
      assert.ok(compiled.body.specIR.revision > prevSpecRev);
      assert.ok(compiled.body.board.nodes.length >= 2);
      assert.ok(compiled.body.board.edges.length >= 1);

      // 8. Schedules + Unread Queue Drain + Dashboard Summary
      const createdSch = await apiJson<{
        readonly schedule: ScheduledTriggerRecord;
      }>(base, token, 'POST', `/api/v4/sessions/${demoSid}/collab/schedules`, {
        targetAgentId: 'agent-pm',
        intervalLabel: '每 30 分钟',
        promptText: '检查待定开放问题',
      });
      assert.equal(createdSch.status, 201);

      const scheduleId = createdSch.body.schedule.id;
      const scheduleList = await apiJson<{schedules: ScheduledTriggerRecord[]}>(
        base,
        token,
        'GET',
        `/api/v4/sessions/${demoSid}/collab/schedules`,
      );
      assert.ok(scheduleList.body.schedules.some(s => s.id === scheduleId));
      assert.ok(
        !runtime.master.collab.listSchedules().some(s => s.id === scheduleId),
      );
      const postsBefore = runtime.master.collab.listPosts(demoSid).length;
      const invoke = t.mock.method(
        runtime.master.gateway,
        'invokeAgentModel',
        async () => ({
          mode: 'local-deterministic' as const,
          modelLabel: 'Offline',
          providerName: null,
          text: null,
        }),
      );
      const failed = await apiJson<{code: string}>(
        base,
        token,
        'POST',
        `/api/v4/collab/schedules/${scheduleId}/run`,
        {},
      );
      assert.equal(failed.status, 503);
      assert.equal(failed.body.code, 'ADAPTER_UNAVAILABLE');
      assert.equal(
        runtime.master.collab.listPosts(demoSid).length,
        postsBefore,
      );
      const unrun = runtime.master.collab
        .listSchedules(demoSid)
        .find(s => s.id === scheduleId)!;
      assert.equal(unrun.runCount, 0);
      assert.equal(unrun.lastRunAt, null);
      const reply = 'There are two open questions for PM review.';
      invoke.mock.mockImplementation(async () => ({
        mode: 'live-cli' as const,
        modelLabel: 'test provider',
        providerName: null,
        text: reply,
      }));
      const ranSch = await apiJson<{
        readonly schedule: ScheduledTriggerRecord;
        readonly dashboard: DashboardSummaryPayload;
      }>(
        base,
        token,
        'POST',
        `/api/v4/collab/schedules/${createdSch.body.schedule.id}/run`,
        {},
      );
      assert.equal(ranSch.status, 200);
      assert.equal(ranSch.body.schedule.runCount, 1);
      invoke.mock.restore();
      assert.ok(
        runtime.master.collab
          .listPosts(demoSid)
          .some(
            p =>
              p.channelId === createdSch.body.schedule.channelId &&
              p.content === reply,
          ),
      );
      assert.ok(
        !ranSch.body.dashboard.schedules.some(s => s.id === scheduleId),
      );
      assert.ok(ranSch.body.dashboard.agents.length >= 6);
      assert.ok(ranSch.body.dashboard.recentEdits.length >= 1);

      const drained = await apiJson<{readonly processed: number}>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sessionId}/collab/unread/drain`,
        {},
      );
      assert.equal(drained.status, 200);

      const delSch = await apiJson<{readonly ok: boolean}>(
        base,
        token,
        'DELETE',
        `/api/v4/collab/schedules/${createdSch.body.schedule.id}`,
      );
      assert.equal(delSch.status, 200);
      assert.equal(delSch.body.ok, true);
    } finally {
      await runtime.stop();
      rmSync(dataDir, {recursive: true, force: true});
      rmSync(projectDir, {recursive: true, force: true});
    }
  });

  it('compiles >4-module PRDs with real non-goals, boundary matrix, NFR budget, UI contracts, and non-overlapping BoardNodes', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-spec-ir-data-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'harnessless-spec-ir-repo-'));
    const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

    try {
      await runtime.start();
      const base = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;

      const onboarded = await apiJson<V4SessionDetail>(
        base,
        token,
        'POST',
        '/api/v4/onboard-folder',
        {
          folderPath: projectDir,
          title: 'ForgeBench Graph Workbench',
          mode: 'team',
          executionMode: 'local',
        },
      );
      assert.equal(onboarded.status, 201);
      const sid = onboarded.body.session.id;
      const blocks = onboarded.body.collabDoc!.blocks;

      const patchBlock = async (sectionKey: string, markdown: string) => {
        const blk = blocks.find(b => b.sectionKey === sectionKey);
        assert.ok(blk, `missing block ${sectionKey}`);
        const res = await apiJson<{readonly doc: CollabDocSnapshot}>(
          base,
          token,
          'PATCH',
          `/api/v4/sessions/${sid}/collab/doc/blocks/${blk.id}`,
          {markdown, authorName: 'Spec Architect'},
        );
        assert.equal(res.status, 200);
      };

      await patchBlock(
        'goals',
        [
          '- Support interactive DAG visualization for 10k nodes',
          '- Enforce deterministic light and dark theme switching',
          '## Non-Goals',
          '- Do not execute arbitrary remote plugins without sandbox isolation',
          '- Do not ship unverified canvas SVG coordinate NaN states',
        ].join('\n'),
      );

      await patchBlock(
        'functional_scope',
        [
          '1. Parser Engine: Parse JSON/YAML AST in `src/modules/parser/**`',
          '   - Emit HTTP 400 error on malformed syntax',
          '2. Graph Layout Engine: Compute DAG coordinates in `src/modules/layout/**`',
          '   - Reject cyclic references with 409 conflict',
          '3. Interactive Canvas UI: Render React Flow graph with `data-testid="graph-canvas"` and modal inspector',
          '4. Theme Token Layer: Sync light and dark CSS variables cleanly',
          '5. Export Pipeline: Export deterministic PNG and SVG snapshots',
          '6. Gate Auditor: Validate zero sibling UI box overlap and P95 latency budget',
        ].join('\n'),
      );

      await patchBlock(
        'non_functional',
        [
          '- Latency P95 under 120 ms at 500 rps',
          '- Memory usage bounded via O(1) streaming chunking',
        ].join('\n'),
      );

      await patchBlock(
        'acceptance_criteria',
        [
          '- Malformed payload -> HTTP 400 explicit JSON error without panicking',
          '- Concurrent request conflict -> 409 conflict status preserved',
          '- Timeout > 3000ms aborts cleanly via AbortController',
        ].join('\n'),
      );

      const compiled = await apiJson<{
        readonly specIR: SpecIRContract;
        readonly board: BoardSceneDoc;
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sid}/collab/doc/compile-spec`,
        {},
      );
      assert.equal(compiled.status, 200);

      const {specIR, board} = compiled.body;
      assert.equal(specIR.modules.length, 6);
      assert.ok(
        specIR.nonGoals.some(g => g.includes('arbitrary remote plugins')),
      );
      assert.ok((specIR.boundaryErrorMatrix?.length ?? 0) >= 2);
      assert.equal(specIR.nonFunctionalBudget?.latencyP95Ms, 120);
      assert.equal(specIR.nonFunctionalBudget?.concurrencyTarget, 500);
      assert.ok(specIR.nonFunctionalBudget?.maxMemoryModel?.includes('O(1)'));
      assert.ok((specIR.uiStateTransitions?.length ?? 0) >= 4);
      assert.ok(specIR.semanticAnchors?.some(a => a.testId === 'graph-canvas'));

      // Verify strict zero pairwise overlap across all compiled BoardNodes
      for (let i = 0; i < board.nodes.length; i++) {
        const a = board.nodes[i]!;
        for (let j = i + 1; j < board.nodes.length; j++) {
          const b = board.nodes[j]!;
          const overlaps =
            a.x < b.x + b.width &&
            a.x + a.width > b.x &&
            a.y < b.y + b.height &&
            a.y + a.height > b.y;
          assert.equal(
            overlaps,
            false,
            `Board nodes ${a.id} and ${b.id} must not overlap`,
          );
        }
      }
    } finally {
      await runtime.stop();
      rmSync(dataDir, {recursive: true, force: true});
      rmSync(projectDir, {recursive: true, force: true});
    }
  });

  it('supports Google-Docs anchored comments, suggestions, queued steering batch apply, nested review council, and English demo seed', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-gdoc-data-'));
    const projectDir = mkdtempSync(join(tmpdir(), 'harnessless-gdoc-repo-'));
    const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

    try {
      await runtime.start();
      const base = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;

      // 1. Seed demo session strictly in English mode
      const demoEn = await apiJson<V4SessionDetail>(
        base,
        token,
        'POST',
        '/api/v4/demo-run',
        {mode: 'team', language: 'en'},
      );
      assert.equal(demoEn.status, 201);
      const doc = demoEn.body.collabDoc!;
      assert.ok(doc, 'collabDoc must exist on English demo run');
      assert.equal(/[\u4e00-\u9fff]/.test(demoEn.body.session.title), false);
      assert.equal(/[\u4e00-\u9fff]/.test(doc.title), false);
      assert.equal(
        /[\u4e00-\u9fff]/.test(doc.blocks.map(b => b.title).join(' ')),
        false,
      );
      assert.ok((demoEn.body.channels ?? []).length >= 3);

      const sid = demoEn.body.session.id;
      const nfrBlk = doc.blocks.find(b => b.sectionKey === 'non_functional')!;
      assert.ok(nfrBlk, 'non_functional block must exist');

      // 2. Add anchored selection comment + suggested replacement
      const anchorQuote = nfrBlk.markdown.split(/\r?\n/)[0]!;
      const suggestedReplacement =
        '- **Latency SLA**: P95 API validation under 80 ms at 500 RPS';
      const added = await apiJson<{
        readonly doc: CollabDocSnapshot;
        readonly detail: V4SessionDetail;
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sid}/collab/doc/blocks/${nfrBlk.id}/comment`,
        {
          text: 'Tighten P95 latency SLA with explicit RPS target',
          anchorQuote,
          suggestedReplacement,
          queuedForSteering: true,
          language: 'en',
        },
      );
      assert.equal(added.status, 201);
      const addedComment = added.body.doc.blocks
        .find(b => b.id === nfrBlk.id)!
        .comments.at(-1)!;
      assert.equal(addedComment.anchorQuote, anchorQuote);
      assert.equal(addedComment.suggestedReplacement, suggestedReplacement);
      assert.equal(addedComment.status, 'open');
      assert.equal(addedComment.queuedForSteering, true);

      // 3. Reply then Accept suggestion -> writes replacement into block & marks accepted
      const replied = await apiJson<{readonly doc: CollabDocSnapshot}>(
        base,
        token,
        'PATCH',
        `/api/v4/sessions/${sid}/collab/doc/blocks/${nfrBlk.id}/comments/${addedComment.id}`,
        {action: 'reply', replyText: 'Verified feasible with cache indexing.'},
      );
      assert.equal(replied.status, 200);
      assert.equal(
        replied.body.doc.blocks
          .find(b => b.id === nfrBlk.id)!
          .comments.find(c => c.id === addedComment.id)!.replies?.length,
        1,
      );

      const accepted = await apiJson<{
        readonly doc: CollabDocSnapshot;
      }>(
        base,
        token,
        'PATCH',
        `/api/v4/sessions/${sid}/collab/doc/blocks/${nfrBlk.id}/comments/${addedComment.id}`,
        {action: 'accept'},
      );
      assert.equal(accepted.status, 200);
      assert.equal(
        accepted.body.doc.blocks
          .find(b => b.id === nfrBlk.id)!
          .comments.find(c => c.id === addedComment.id)!.status,
        'accepted',
      );
      assert.ok(
        accepted.body.doc.blocks
          .find(b => b.id === nfrBlk.id)!
          .markdown.includes(suggestedReplacement),
      );

      // 4. Queue another comment -> batch apply via steering capsule
      const overviewBlk = doc.blocks.find(b => b.sectionKey === 'overview')!;
      const q2 = await apiJson<{readonly doc: CollabDocSnapshot}>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sid}/collab/doc/blocks/${overviewBlk.id}/comment`,
        {
          text: 'Document explicit dual-approval operator audit log scope',
          anchorQuote: overviewBlk.markdown.split(/\r?\n/)[0],
          queuedForSteering: true,
          language: 'en',
        },
      );
      assert.equal(q2.status, 201);
      const q2CommentId = q2.body.doc.blocks
        .find(b => b.id === overviewBlk.id)!
        .comments.at(-1)!.id;

      const applied = await apiJson<{
        readonly doc: CollabDocSnapshot;
        readonly appliedCount: number;
        readonly detail: V4SessionDetail;
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sid}/collab/doc/apply-comments`,
        {
          prompt: 'Apply queued doc edits and tighten audit wording',
          commentIds: [q2CommentId],
        },
      );
      assert.equal(applied.status, 200);
      assert.equal(applied.body.appliedCount, 1);
      const q2After = applied.body.doc.blocks
        .find(b => b.id === overviewBlk.id)!
        .comments.find(c => c.id === q2CommentId)!;
      assert.equal(q2After.status, 'resolved');

      // 5. Run Closed Nested Review Council -> anchored comments + 1 meeting_card root post + turn-by-turn thread replies
      const postsBeforeCouncil = applied.body.detail.posts ?? [];
      const topLevelBefore = postsBeforeCouncil.filter(
        p => !p.parentPostId,
      ).length;
      const council = await apiJson<{
        readonly report: {
          readonly rounds: number;
          readonly addedCommentsCount: number;
        };
        readonly detail: V4SessionDetail;
      }>(
        base,
        token,
        'POST',
        `/api/v4/sessions/${sid}/collab/doc/council-review`,
        {language: 'en'},
      );
      assert.equal(council.status, 200);
      assert.ok(council.body.report.rounds >= 1);
      assert.ok(council.body.report.addedCommentsCount >= 1);
      const postsAfterCouncil = council.body.detail.posts ?? [];
      const topLevelAfter = postsAfterCouncil.filter(p => !p.parentPostId);
      assert.equal(topLevelAfter.length, topLevelBefore + 1);
      const beforeIds = new Set(postsBeforeCouncil.map(p => p.id));
      const meetingRoot = topLevelAfter.find(
        p =>
          !beforeIds.has(p.id) &&
          (p.attachments ?? []).some(a => a.kind === 'meeting_card'),
      );
      assert.ok(
        meetingRoot,
        'Council must emit a meeting_card thread root post',
      );
      const meetingReplies = postsAfterCouncil.filter(
        p => p.parentPostId === meetingRoot!.id,
      );
      assert.ok(
        meetingReplies.length >= 3,
        'Council meeting thread must contain turn-by-turn discussion replies',
      );
    } finally {
      await runtime.stop();
      rmSync(dataDir, {recursive: true, force: true});
      rmSync(projectDir, {recursive: true, force: true});
    }
  });

  it('synchronizes real Yjs CRDT WebSocket updates across authenticated clients and enforces WS auth', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'harnessless-yjs-data-'));
    const runtime = new ForgeRuntime({dataDir, seedDemoOnEmpty: false});

    try {
      await runtime.start();
      const base = runtime.httpServer.apiBaseUrl;
      const token = runtime.httpServer.sessionToken;

      const demo = await apiJson<V4SessionDetail>(
        base,
        token,
        'POST',
        '/api/v4/demo-run',
        {mode: 'team', language: 'en'},
      );
      assert.equal(demo.status, 201);
      const sid = demo.body.session.id;

      const info = await apiJson<{
        readonly roomKey: string;
        readonly localWsUrl: string;
        readonly peerCount: number;
      }>(base, token, 'GET', `/api/v4/sessions/${sid}/collab/doc/sync-info`);
      assert.equal(info.status, 200);
      assert.ok(info.body.localWsUrl.includes('/ws/yjs/'));
      assert.equal(info.body.peerCount, 0);

      // 1. Unauthenticated upgrade must be rejected
      await assert.rejects(
        () =>
          new Promise<void>((resolve, reject) => {
            const unauth = new WebSocket(info.body.localWsUrl);
            unauth.once('open', () => {
              unauth.close();
              resolve();
            });
            unauth.once('unexpected-response', (_req, res) => {
              reject(new Error(`Rejected with HTTP ${res.statusCode}`));
            });
            unauth.once('error', err => {
              reject(err);
            });
          }),
      );

      // 2. Two authenticated Yjs WebSocket peers connect and merge updates
      const authedUrl = `${info.body.localWsUrl}?token=${encodeURIComponent(token)}`;
      const wsA = new WebSocket(authedUrl);
      const wsB = new WebSocket(authedUrl);

      const waitForMessage = (
        ws: WebSocket,
        type: string,
      ): Promise<{
        readonly type: string;
        readonly updateB64?: string;
        readonly peers?: readonly {readonly clientId: string}[];
      }> =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`Timeout waiting for WS message: ${type}`)),
            5000,
          );
          const onMsg = (raw: WebSocket.RawData): void => {
            const text =
              typeof raw === 'string'
                ? raw
                : Buffer.isBuffer(raw)
                  ? raw.toString('utf8')
                  : String(raw);
            const parsed = JSON.parse(text) as {
              readonly type: string;
              readonly updateB64?: string;
              readonly peers?: readonly {readonly clientId: string}[];
            };
            if (parsed.type === type) {
              clearTimeout(timer);
              ws.off('message', onMsg);
              resolve(parsed);
            }
          };
          ws.on('message', onMsg);
        });

      const [syncA, syncB] = await Promise.all([
        waitForMessage(wsA, 'sync-state'),
        waitForMessage(wsB, 'sync-state'),
      ]);
      assert.ok(typeof syncA.updateB64 === 'string');
      assert.ok(typeof syncB.updateB64 === 'string');

      const infoConnected = await apiJson<{readonly peerCount: number}>(
        base,
        token,
        'GET',
        `/api/v4/sessions/${sid}/collab/doc/sync-info`,
      );
      assert.equal(infoConnected.status, 200);
      assert.equal(infoConnected.body.peerCount, 2);

      const docA = new Y.Doc();
      const docB = new Y.Doc();
      if (syncA.updateB64) {
        Y.applyUpdate(
          docA,
          new Uint8Array(Buffer.from(syncA.updateB64, 'base64')),
        );
      }
      if (syncB.updateB64) {
        Y.applyUpdate(
          docB,
          new Uint8Array(Buffer.from(syncB.updateB64, 'base64')),
        );
      }

      const bUpdatePromise = waitForMessage(wsB, 'yjs-update');
      docA.on('update', (update: Uint8Array) => {
        wsA.send(
          JSON.stringify({
            type: 'yjs-update',
            updateB64: Buffer.from(update).toString('base64'),
          }),
        );
      });
      docA.getText('crdt-check').insert(0, 'Live CRDT Sync OK');

      const relayed = await bUpdatePromise;
      assert.ok(relayed.updateB64);
      Y.applyUpdate(
        docB,
        new Uint8Array(Buffer.from(relayed.updateB64, 'base64')),
      );
      assert.equal(docB.getText('crdt-check').toString(), 'Live CRDT Sync OK');

      wsA.close();
      wsB.close();
    } finally {
      await runtime.stop();
      rmSync(dataDir, {recursive: true, force: true});
    }
  });
});
