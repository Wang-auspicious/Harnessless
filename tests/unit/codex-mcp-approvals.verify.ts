import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CodexApprovals,
  MCP_ELICITATION,
} from '../../src/main/codex/codex-approvals.ts';
import {initializeCodexAppServerConnection} from '../../src/main/codex/codex-app-server-handshake.ts';
import {buildCodexThreadOpenConfig} from '../../src/main/codex/codex-thread-config.ts';
import {
  answerNativeProviderPrompt,
  isNativeProviderPromptLive,
} from '../../src/main/providers/native-provider-prompts.ts';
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
  t.mock.timers.tick(300_000);
  assert.ok(isNativeProviderPromptLive(prompts[1]!.id));
  assert.equal(replies.length, 1);
  await answerNativeProviderPrompt(prompts[1]!.id, {action: 'cancel'});
  assert.throws(() =>
    answerNativeProviderPrompt(prompts[1]!.id, {action: 'allow'}),
  );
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

test('unattended Codex Workers decline requests to extend file or command permissions', () => {
  const replies: object[] = [];
  const approvals = new CodexApprovals(undefined, () => {});
  for (const [method, params] of [
    ['item/fileChange/requestApproval', {}],
    ['item/fileChange/requestApproval', {grantRoot: 'other-project'}],
    ['item/commandExecution/requestApproval', {command: 'example'}],
  ] as const) {
    approvals.receive(
      method,
      method,
      {threadId: 'thread', turnId: 'turn', ...params},
      scope,
      r => replies.push(r),
    );
  }
  assert.deepEqual(replies, Array(3).fill({decision: 'cancel'}));
});

test('full-access mode auto-accepts mounted harnessless tools and native approvals while keeping external MCP forms interactive', async () => {
  const prompts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const approvals = new CodexApprovals(
    p => prompts.push(p),
    () => {},
  );
  const fullScope = {...scope, permissionMode: 'full-access' as const};
  approvals.receive(0, MCP_ELICITATION, request, fullScope, r =>
    replies.push(r),
  );
  approvals.receive(
    1,
    'item/commandExecution/requestApproval',
    {threadId: 'thread', turnId: 'turn', command: 'npm test'},
    fullScope,
    r => (replies as object[]).push(r),
  );
  assert.deepEqual(replies, [
    {action: 'accept', content: {}},
    {decision: 'accept'},
  ]);
  assert.equal(prompts.length, 0);

  approvals.receive(
    2,
    MCP_ELICITATION,
    {
      ...request,
      serverName: 'node_repl',
      _meta: {},
      message: 'Run external MCP?',
    },
    fullScope,
    r => (replies as object[]).push(r),
  );
  assert.equal(prompts.length, 1);
  await answerNativeProviderPrompt(prompts[0]!.id, {action: 'allow'});
  assert.deepEqual(replies.at(-1), {action: 'accept', content: {}});
  approvals.close();
});

test('Codex handshake and thread config apply permissionMode and inheritExternalMcp isolation', async () => {
  const sent: Array<{method: string; params?: Record<string, unknown>}> = [];
  await initializeCodexAppServerConnection({
    request: async (method, params) => {
      sent.push({method, params});
      return {};
    },
    notify: (method, params) => {
      sent.push({method, params});
    },
  });
  assert.equal(sent[0]?.method, 'initialize');
  assert.deepEqual((sent[0]?.params as {capabilities?: unknown}).capabilities, {
    experimentalApi: true,
    requestAttestation: false,
    mcpServerOpenaiFormElicitation: false,
    extensions: {'openai/standard-form-input': {}},
  });
  assert.equal(sent[1]?.method, 'initialized');

  const isolated = buildCodexThreadOpenConfig({
    permissionMode: 'full-access',
    inheritExternalMcp: false,
    hostTools: true,
    servers: {
      harnessless: {command: 'node'},
      node_repl: {command: 'node'},
    },
  });
  assert.equal(isolated.approvalPolicy, 'never');
  assert.equal(isolated.sandbox, 'danger-full-access');
  assert.equal(isolated.config?.['mcp_servers.node_repl.enabled'], false);
  assert.equal(isolated.config?.['mcp_servers.harnessless.enabled'], undefined);

  const inherited = buildCodexThreadOpenConfig({
    permissionMode: 'full-access',
    inheritExternalMcp: true,
    hostTools: true,
    servers: {
      harnessless: {command: 'node'},
      node_repl: {command: 'node'},
    },
  });
  assert.equal(inherited.config?.['mcp_servers.node_repl.enabled'], undefined);

  const readOnly = buildCodexThreadOpenConfig({
    permissionMode: 'full-access',
    readOnly: true,
  });
  assert.equal(readOnly.sandbox, 'read-only');
});
