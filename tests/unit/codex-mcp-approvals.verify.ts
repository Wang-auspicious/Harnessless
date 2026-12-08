import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CodexApprovals,
  MCP_ELICITATION,
} from '../../src/main/providers/codex-approvals.ts';
import {answerNativeProviderPrompt} from '../../src/main/providers/native-provider-prompts.ts';
import type {NativeProviderPrompt} from '../../src/shared/native-provider-prompt.ts';

const scope = {
  threadId: 'thread',
  turnId: 'turn',
  cwd: 'project',
  mountedHost: true,
};
const request = {
  threadId: 'thread',
  turnId: 'turn',
  serverName: 'harnessless',
  mode: 'form',
  message: 'Allow this tool?',
  requestedSchema: {type: 'object', properties: {}},
  _meta: {
    codex_approval_kind: 'mcp_tool_call',
    tool_name: 'spec_workflow_run',
    tool_params: {action: 'ground'},
  },
};

test('Codex returns exactly one result on the original request and resumes idle detection after the last prompt', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const prompts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const waiting: boolean[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    w => waiting.push(w),
  );
  const receive = (id: number) =>
    approvals.receive(id, MCP_ELICITATION, request, scope, r =>
      replies.push({id, ...r}),
    );
  receive(0);
  receive(1);
  await answerNativeProviderPrompt(prompts[0]!.id, {action: 'allow'});
  assert.deepEqual(replies, [{id: 0, action: 'accept', content: {}}]);
  assert.equal(waiting.includes(false), false);
  t.mock.timers.tick(90_000);
  assert.equal(prompts.at(-1)?.status, 'expired');
  assert.deepEqual(replies[1], {id: 1, action: 'cancel'});
  assert.equal(waiting.at(-1), false);
  receive(2);
  await answerNativeProviderPrompt(prompts.at(-1)!.id, {action: 'deny'});
  assert.deepEqual(replies[2], {id: 2, action: 'decline'});
  assert.equal(prompts.at(-1)?.decision, 'deny');
  receive(3);
  const withdrawn = prompts.at(-1)!.id;
  approvals.resolved(3);
  assert.throws(() => answerNativeProviderPrompt(withdrawn, {action: 'allow'}));
  approvals.close();
  assert.equal(replies.length, 3);
});

test('only mounted host control calls auto-complete, and ordinary forms carry user-entered content', async () => {
  const prompts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    () => {},
  );
  const plan = {
    ...request,
    _meta: {...request._meta, tool_name: 'plan_update'},
  };
  const reply = (r: object) => replies.push(r);
  approvals.receive(0, MCP_ELICITATION, plan, scope, reply);
  approvals.receive(
    1,
    MCP_ELICITATION,
    plan,
    {...scope, mountedHost: false},
    reply,
  );
  approvals.receive(
    2,
    MCP_ELICITATION,
    {...plan, threadId: 'other'},
    scope,
    reply,
  );
  assert.deepEqual(replies, [
    {action: 'accept', content: {}},
    {action: 'cancel'},
  ]);
  assert.equal(prompts.length, 1);
  approvals.receive(
    3,
    MCP_ELICITATION,
    {
      ...request,
      _meta: {},
      requestedSchema: {type: 'object', properties: {count: {type: 'number'}}},
    },
    scope,
    reply,
  );
  await answerNativeProviderPrompt(prompts.at(-1)!.id, {
    action: 'answer',
    answers: [{selected: [], other: '{"count":2}'}],
  });
  assert.deepEqual(replies.at(-1), {action: 'accept', content: {count: 2}});
  approvals.close();
});

test('a repeated ground only skips approval for an existing project change, and cancellation never becomes denial', async () => {
  const prompts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    () => {},
  );
  const project = {
    ...scope,
    hasGroundedChange: (id: string) => id === 'existing',
  };
  for (const changeId of ['existing', 'new']) {
    approvals.receive(
      changeId,
      MCP_ELICITATION,
      {
        ...request,
        _meta: {...request._meta, tool_params: {action: 'ground', changeId}},
      },
      project,
      r => replies.push(r),
    );
  }
  assert.equal(prompts.length, 1);
  await answerNativeProviderPrompt(prompts[0]!.id, {action: 'cancel'});
  assert.deepEqual(replies, [
    {action: 'accept', content: {}},
    {action: 'cancel'},
  ]);
  assert.equal(prompts.at(-1)?.status, 'cancelled');
  approvals.receive(0, MCP_ELICITATION, request, project, () => false);
  assert.throws(
    () => answerNativeProviderPrompt(prompts.at(-1)!.id, {action: 'allow'}),
    /no longer accepting/,
  );
  assert.equal(prompts.at(-1)?.status, 'worker-ended');
});
