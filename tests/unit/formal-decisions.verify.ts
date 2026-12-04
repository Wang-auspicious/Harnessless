import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {describeWorkspaceProjects} from '../../src/main/git/workspace-project-summary.ts';
import {ForgeRuntime} from '../../src/main/daemon/runtime.ts';

test('formal open decisions appear in the workspace without duplicating notifications', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'forge-formal-decisions-'));
  let runtime = new ForgeRuntime({dataDir: directory, seedDemoOnEmpty: false});
  try {
    await runtime.start();
    const folder = join(directory, 'formal-project');
    mkdirSync(folder);
    const project = await runtime.master.onboardFolder({
      folderPath: folder,
      title: '工时小计',
    });
    const sessionId = project.session.id;
    const otherFolder = join(directory, 'other-project');
    mkdirSync(otherFolder);
    const other = await runtime.master.onboardFolder({
      folderPath: otherFolder,
      title: '读书清单',
    });
    const source = await runtime.master.collab.postToChannel(sessionId, {
      content: '名称？输入？格式？统计？显示？',
      allowCli: false,
    });
    assert.equal(runtime.master.commands.listDecisions(sessionId).length, 0);
    assert.equal(runtime.master.superagent.getOverview().needsYou.length, 0);
    const actor = {kind: 'human', id: 'decision-owner'} as const;
    const command = (
      commandId: string,
      args: Record<string, unknown>,
      idempotencyKey: string,
      expectedRevision?: number,
    ) =>
      runtime.master.commands.registry.dispatch({
        sessionId,
        commandId,
        args,
        actor,
        idempotencyKey,
        expectedRevision,
      });
    const packet = await command(
      'packet.create',
      {
        packetId: 'first-packet',
        title: '工时输入规则',
        rawIntent: '计算总工时',
        originMode: 'brownfield',
        estimatedModulesTouched: 1,
      },
      'open-packet',
    );
    assert.equal(packet.status, 'executed');
    assert.equal(
      (
        await command(
          'packet.stage.advance',
          {packetId: 'first-packet'},
          'advance-packet',
        )
      ).status,
      'executed',
    );
    const args = {
      packetId: 'first-packet',
      decisionId: 'rounding-rule',
      question: '是否接受半分钟记录？',
      options: [
        {id: 'integer', label: '仅整数'},
        {id: 'fraction', label: '接受半分钟'},
      ],
      reversibility: 'one_way_door',
      recommendedOptionId: 'integer',
      sourcePostId: source.post.id,
      sourceChannelId: source.post.channelId,
      choiceKey: 'rounding',
    };
    assert.equal(
      (await command('decision.item.open', args, 'open-rounding')).status,
      'executed',
    );
    assert.equal(
      (await command('decision.item.open', args, 'open-rounding')).status,
      'replayed',
    );
    assert.equal(
      (
        await command(
          'decision.item.open',
          {...args, decisionId: 'duplicate'},
          'open-retry-other-key',
        )
      ).status,
      'executed',
    );
    assert.equal(runtime.master.commands.listDecisions(sessionId).length, 1);
    assert.equal(runtime.store.suite.listInbox().length, 0);
    const attention = runtime.master.superagent.getOverview().needsYou;
    assert.equal(attention.length, 1);
    assert.equal(attention[0]?.decision?.source?.postId, source.post.id);
    assert.equal(
      attention[0]?.decision?.source?.channelId,
      source.post.channelId,
    );
    assert.equal(
      runtime.master.commands.listDecisions(other.session.id).length,
      0,
    );
    assert.equal(
      (
        await runtime.master.commands.registry.dispatch({
          sessionId: other.session.id,
          actor,
          commandId: 'packet.create',
          args: {
            packetId: 'other-packet',
            title: '读书事项',
            rawIntent: '记录一次阅读',
            originMode: 'brownfield',
            estimatedModulesTouched: 1,
          },
        })
      ).status,
      'executed',
    );
    const foreignSource = await runtime.master.commands.registry.dispatch({
      sessionId: other.session.id,
      actor,
      commandId: 'decision.item.open',
      args: {...args, decisionId: 'foreign', packetId: 'other-packet'},
    });
    assert.ok(
      foreignSource.status === 'rejected' &&
        foreignSource.errorCode === 'NOT_FOUND',
    );
    assert.equal(
      runtime.master.commands.listDecisions(other.session.id).length,
      0,
    );
    assert.match(
      describeWorkspaceProjects(
        runtime.store,
        directory,
        'zh-CN',
        'conversation',
      ),
      /待确认事项共 1 项/,
    );
    const blocked = await command(
      'packet.spec.freeze',
      {packetId: 'first-packet'},
      'blocked-freeze',
    );
    assert.equal(blocked.status, 'rejected');
    assert.ok(
      blocked.status === 'rejected' && blocked.errorCode === 'GATE_FAILED',
    );
    const chosen = {
      decisionId: 'rounding-rule',
      chosenOptionId: 'fraction',
      rationale: '用户接受半分钟',
    };
    const [first, stale] = await Promise.all([
      command('decision.item.resolve', chosen, 'answer', 1),
      command(
        'decision.item.resolve',
        {...chosen, chosenOptionId: 'integer'},
        'stale-answer',
        1,
      ),
    ]);
    assert.equal(first.status, 'executed');
    assert.ok(
      stale.status === 'rejected' &&
        stale.errorCode === 'CONFLICT_STALE_REVISION',
    );
    assert.equal(
      (await command('decision.item.resolve', chosen, 'answer', 1)).status,
      'replayed',
    );
    assert.equal(runtime.master.superagent.getOverview().needsYou.length, 0);
    const frozen = await runtime.master.commands.registry.dispatch({
      sessionId,
      actor,
      commandId: 'packet.spec.freeze',
      args: {packetId: 'first-packet'},
      confirmed: true,
      idempotencyKey: 'freeze-after-answer',
    });
    assert.equal(frozen.status, 'executed');
    await runtime.stop();
    runtime = new ForgeRuntime({dataDir: directory, seedDemoOnEmpty: false});
    await runtime.start();
    assert.equal(runtime.master.superagent.getOverview().needsYou.length, 0);
    assert.equal(
      runtime.master.commands.getDecision(sessionId, 'rounding-rule')?.revision,
      2,
    );
    assert.equal(
      runtime.master.commands.getDecision(sessionId, 'rounding-rule')
        ?.chosenOptionId,
      'fraction',
    );
    assert.equal(
      runtime.master.commands.getDecision(sessionId, 'rounding-rule')?.source
        ?.postId,
      source.post.id,
    );
  } finally {
    await runtime.stop();
    rmSync(directory, {
      force: true,
      recursive: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});
