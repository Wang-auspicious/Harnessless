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
  const formId = prompts.at(-1)!.id;
  assert.throws(
    () =>
      answerNativeProviderPrompt(formId, {
        action: 'answer',
        answers: [{selected: [], other: 'yes'}],
      }),
    /数字/,
  );
  await answerNativeProviderPrompt(formId, {
    action: 'answer',
    answers: [{selected: [], other: '2'}],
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
    hostPermission: {
      autonomous: (tool: string, args: Record<string, unknown>) =>
        tool === 'spec_workflow_run' &&
        args.action === 'ground' &&
        args.changeId === 'existing',
      confirmed: () => {},
    },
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

test('an empty node_repl form requires a person and accepts once with empty content', async () => {
  const prompts: NativeProviderPrompt[] = [];
  const results: object[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    () => {},
  );
  approvals.receive(
    'e',
    MCP_ELICITATION,
    {
      ...request,
      serverName: 'node_repl',
      _meta: {},
      message: 'Allow Codex to use electron?',
    },
    scope,
    r => results.push(r),
  );
  assert.equal(results.length, 0);
  assert.deepEqual(prompts[0]?.questions, []);
  const id = prompts[0]!.id;
  await answerNativeProviderPrompt(id, {action: 'allow'});
  assert.throws(() => answerNativeProviderPrompt(id, {action: 'allow'}));
  assert.deepEqual(results, [{action: 'accept', content: {}}]);
});

test('nested form values retain JSON types and unknown constraints cannot be accepted', async () => {
  const prompts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    () => {},
  );
  const receive = (requestedSchema: object) =>
    approvals.receive(
      prompts.length,
      MCP_ELICITATION,
      {...request, _meta: {}, mode: 'openai/form', requestedSchema},
      scope,
      r => replies.push(r),
    );
  receive({
    type: 'object',
    required: ['details'],
    properties: {
      details: {
        type: 'object',
        required: ['active', 'name'],
        properties: {
          active: {type: 'boolean'},
          name: {type: 'string'},
          mode: {type: 'string', enum: ['one', 'two']},
        },
      },
    },
  });
  const id = prompts.at(-1)!.id;
  await answerNativeProviderPrompt(id, {
    action: 'answer',
    answers: [
      {selected: [1], other: ''},
      {selected: [], other: 'test'},
      {selected: [0], other: ''},
    ],
  });
  assert.deepEqual(replies, [
    {
      action: 'accept',
      content: {details: {active: false, name: 'test', mode: 'one'}},
    },
  ]);
  receive({type: 'object', properties: {}, not: {type: 'object'}});
  const unsupported = prompts.at(-1)!;
  assert.ok(unsupported.unsupportedReason);
  assert.throws(() =>
    answerNativeProviderPrompt(unsupported.id, {action: 'allow'}),
  );
  await answerNativeProviderPrompt(unsupported.id, {action: 'cancel'});
  assert.deepEqual(replies.at(-1), {action: 'cancel'});
});

test('repository probes can reuse only the mounted session project authorization', () => {
  const results: object[] = [],
    prompts: NativeProviderPrompt[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    () => {},
  );
  for (const repoId of ['mine', 'other'])
    approvals.receive(
      repoId,
      MCP_ELICITATION,
      {
        ...request,
        _meta: {
          ...request._meta,
          tool_name: 'workspace_probe_repo',
          tool_params: {repoId},
        },
      },
      {
        ...scope,
        hostPermission: {
          autonomous: (name, args) =>
            name === 'workspace_probe_repo' && args.repoId === 'mine',
          confirmed: () => {},
        },
      },
      r => results.push(r),
    );
  assert.deepEqual(results, [{action: 'accept', content: {}}]);
  assert.equal(prompts.length, 1);
  approvals.close();
});

test('explicit user freeze intent confirms hostPermission and skips redundant popup while external MCP still asks', () => {
  const prompts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const confirmedCalls: string[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    () => {},
  );
  const freezeReq = {
    ...request,
    _meta: {
      ...request._meta,
      tool_name: 'spec_workflow_run',
      tool_params: {action: 'freeze', workflowId: 'wf-1'},
    },
  };
  approvals.receive(
    'explicit-freeze',
    MCP_ELICITATION,
    freezeReq,
    {
      ...scope,
      userApprovedFreeze: true,
      hostPermission: {
        autonomous: () => false,
        confirmed: (tool, args) =>
          confirmedCalls.push(`${tool}:${String(args.action)}`),
      },
    },
    r => replies.push(r),
  );
  approvals.receive(
    'external-node-repl',
    MCP_ELICITATION,
    {...request, serverName: 'node_repl', _meta: {}},
    {...scope, userApprovedFreeze: true},
    r => replies.push(r),
  );
  assert.deepEqual(replies, [{action: 'accept', content: {}}]);
  assert.deepEqual(confirmedCalls, ['spec_workflow_run:freeze']);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0]?.title, 'node_repl · MCP');
  approvals.close();

  const workerReplies: object[] = [];
  const workerApprovals = new CodexApprovals(undefined, () => {});
  workerApprovals.receive(
    'wk-edit',
    'item/fileChange/requestApproval',
    {threadId: 'thread', turnId: 'turn'},
    {...scope, autoApproveWorktreeEdits: true},
    r => workerReplies.push(r),
  );
  assert.deepEqual(workerReplies, [{decision: 'accept'}]);
});
