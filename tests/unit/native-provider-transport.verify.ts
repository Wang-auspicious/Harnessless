import assert from 'node:assert/strict';
import test from 'node:test';
import {ClaudeNativePrompts} from '../../src/main/providers/claude-native-prompts.ts';
import {claudeTerminalReceipt} from '../../src/main/providers/claude-terminal-receipt.ts';
import {CodexNativeQuestions} from '../../src/main/providers/codex-native-questions.ts';
import {answerNativeProviderPrompt} from '../../src/main/providers/native-provider-prompts.ts';
import {nativeProviderImages} from '../../src/main/providers/native-provider-images.ts';
import type {NativeProviderPrompt} from '../../src/shared/native-provider-prompt.ts';

test('a Claude request only accepts one reply and carries its native identity through closure', () => {
  const receipts: NativeProviderPrompt[] = [];
  const wire: unknown[] = [];
  const adapter = new ClaudeNativePrompts(
    line => {
      wire.push(JSON.parse(line));
      return true;
    },
    prompt => receipts.push(prompt),
    () => undefined,
  );
  const request = {
    type: 'control_request',
    request_id: 'wire-question',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_probe',
      input: {
        questions: [
          {
            question: 'Color?',
            multiSelect: true,
            options: [{label: 'Blue'}, {label: 'Green'}],
          },
        ],
      },
    },
  };
  adapter.observe(request, 'native-session');
  adapter.observe(request, 'native-session');
  assert.equal(receipts.length, 1);
  const prompt = receipts[0]!;
  assert.equal(prompt.sessionId, 'native-session');
  assert.throws(() => answerNativeProviderPrompt(prompt.id, {action: 'allow'}));
  void answerNativeProviderPrompt(prompt.id, {
    action: 'answer',
    answers: [{selected: [1], other: 'Purple'}],
  });
  assert.deepEqual(wire, [
    {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'wire-question',
        response: {
          behavior: 'allow',
          updatedInput: {
            ...request.request.input,
            answers: {'Color?': ['Green', 'Purple']},
          },
          toolUseID: 'toolu_probe',
        },
      },
    },
  ]);
  assert.throws(() => answerNativeProviderPrompt(prompt.id, {action: 'deny'}));

  adapter.observe({...request, request_id: 'later'}, 'native-session');
  const later = receipts.at(-1)!;
  adapter.close();
  assert.deepEqual(receipts.at(-1), {
    ...later,
    status: 'worker-ended',
    decision: undefined,
  });
  assert.throws(() => answerNativeProviderPrompt(later.id, {action: 'deny'}));
  assert.equal(wire.length, 1);
});

test('Claude safety expiry requires a cancellation and matching native tool result', () => {
  const receipts: NativeProviderPrompt[] = [];
  const adapter = new ClaudeNativePrompts(
    () => true,
    prompt => receipts.push(prompt),
    () => undefined,
  );
  adapter.observe(
    {
      type: 'control_request',
      request_id: 'expiry-request',
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        tool_use_id: 'toolu_expiry',
        input: {command: 'printf probe'},
      },
    },
    'native-session',
  );
  adapter.observe(
    {type: 'control_cancel_request', request_id: 'expiry-request'},
    'native-session',
  );
  const result = (tool_use_id: string) => ({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id,
          is_error: true,
          content:
            'The request was denied by a built-in Claude Code safety check.',
        },
      ],
    },
  });
  adapter.observe(result('another-tool'), 'native-session');
  assert.deepEqual(
    receipts.map(receipt => receipt.status),
    ['pending', 'cancelled'],
  );
  adapter.observe(result('toolu_expiry'), 'native-session');
  assert.equal(receipts.at(-1)?.status, 'expired');
  adapter.close();
});

test('the terminal receipt follows the CLI outcome when a local answer loses the race', () => {
  const offered = {
    decision: 'allow',
    by: 'coordinator',
    reason: 'Scoped read',
  } as const;
  assert.deepEqual(
    claudeTerminalReceipt(
      {
        error: true,
        text: 'The request was denied by a built-in Claude Code safety check.',
      },
      offered,
    ),
    {status: 'expired', decision: 'deny'},
  );
  assert.deepEqual(
    claudeTerminalReceipt(
      {
        error: true,
        text: "The user doesn't want to proceed with this tool use.",
      },
      offered,
    ),
    {status: 'answered', decision: 'deny', answeredBy: 'terminal'},
  );
  assert.deepEqual(claudeTerminalReceipt(undefined, offered), {
    status: 'worker-ended',
  });
});

test('Codex question answers retain the native question IDs and cannot be sent twice', () => {
  const receipts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const questions = new CodexNativeQuestions(
    prompt => receipts.push(prompt),
    () => undefined,
  );
  assert.equal(
    questions.receive(
      'codex-request',
      {
        threadId: 'codex-thread',
        itemId: 'codex-item',
        questions: [
          {
            id: 'color',
            question: 'Choose a color',
            options: [{label: 'Blue'}, {label: 'Green'}],
          },
          {id: 'note', question: 'Add a note', options: null},
        ],
      },
      reply => replies.push(reply),
      () => assert.fail('Unexpected interrupt'),
    ),
    true,
  );
  const id = receipts[0]!.id;
  assert.throws(() => answerNativeProviderPrompt(id, {action: 'allow'}));
  void answerNativeProviderPrompt(id, {
    action: 'answer',
    answers: [
      {selected: [0], other: ''},
      {selected: [], other: 'Native answer'},
    ],
  });
  assert.deepEqual(replies, [
    {answers: {color: {answers: ['Blue']}, note: {answers: ['Native answer']}}},
  ]);
  assert.equal(receipts.at(-1)?.status, 'answered');
  assert.throws(() => answerNativeProviderPrompt(id, {action: 'deny'}));
});

test('native image output keeps provider bytes and rejects active image formats', () => {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jMcwAAAAASUVORK5CYII=';
  const url = 'data:image/png;base64,' + png;
  const claude = {
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          content: [
            {
              type: 'image',
              source: {type: 'base64', media_type: 'image/png', data: png},
            },
          ],
        },
      ],
    },
  };
  assert.equal(nativeProviderImages('claude', claude, '.')[0]?.url, url);
  assert.equal(
    nativeProviderImages(
      'codex',
      {
        type: 'item.completed',
        item: {type: 'image_generation', status: 'completed', result: png},
      },
      '.',
    )[0]?.url,
    url,
  );
  assert.deepEqual(
    nativeProviderImages(
      'codex',
      {
        type: 'item.completed',
        item: {
          type: 'image_generation',
          status: 'completed',
          result: 'data:image/svg+xml;base64,PHN2Zz4=',
        },
      },
      '.',
    ),
    [],
  );
});

test('Codex free text is only accepted when the native question allows other', () => {
  const receipts: NativeProviderPrompt[] = [];
  const replies: object[] = [];
  const questions = new CodexNativeQuestions(
    prompt => receipts.push(prompt),
    () => undefined,
  );
  assert.equal(
    questions.receive(
      'scoped-request',
      {
        threadId: 'codex-thread',
        itemId: 'scoped-item',
        questions: [
          {
            id: 'color',
            question: 'Choose a color',
            isOther: false,
            options: [{label: 'Blue'}, {label: 'Green'}],
          },
          {
            id: 'note',
            question: 'Add a note',
            isOther: true,
            options: [{label: 'Short note'}],
          },
        ],
      },
      reply => replies.push(reply),
      () => assert.fail('Unexpected interrupt'),
    ),
    true,
  );
  const id = receipts[0]!.id;
  assert.equal(receipts[0]!.questions[0]!.allowsOther, false);
  assert.equal(receipts[0]!.questions[1]!.allowsOther, true);
  assert.throws(() =>
    answerNativeProviderPrompt(id, {
      action: 'answer',
      answers: [
        {selected: [0], other: 'Purple'},
        {selected: [], other: ''},
      ],
    }),
  );
  assert.deepEqual(replies, []);
  void answerNativeProviderPrompt(id, {
    action: 'answer',
    answers: [
      {selected: [0], other: ''},
      {selected: [], other: 'Detailed note'},
    ],
  });
  assert.deepEqual(replies, [
    {
      answers: {
        color: {answers: ['Blue']},
        note: {answers: ['Detailed note']},
      },
    },
  ]);
});
