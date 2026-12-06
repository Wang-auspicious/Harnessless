import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readDeepSeekCompletion} from '../../src/main/providers/deepseek-api.ts';

test('DeepSeek streaming preserves the private reasoning and complete ordered calls for the next tool round', async () => {
  const encoder = new TextEncoder();
  const lines =
    [
      {
        choices: [
          {
            delta: {
              reasoning_content: '先读',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_read',
                  function: {name: 'read_file', arguments: '{"path":'},
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              reasoning_content: '文件',
              content: 'Checking',
              tool_calls: [{index: 0, function: {arguments: '"README.md"}'}}],
            },
            finish_reason: 'tool_calls',
          },
        ],
      },
      {choices: [], usage: {prompt_tokens: 12}},
    ]
      .map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n')
      .join('') + 'data: [DONE]\r\n\r\n';
  const bytes = encoder.encode(lines);
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }),
  );
  const visible: string[] = [];
  const completion = await readDeepSeekCompletion(response, text =>
    visible.push(text),
  );
  assert.deepEqual(visible, ['Checking']);
  assert.deepEqual(completion, {
    choices: [
      {
        message: {
          role: 'assistant',
          content: 'Checking',
          reasoning_content: '先读文件',
          tool_calls: [
            {
              id: 'call_read',
              type: 'function',
              function: {name: 'read_file', arguments: '{"path":"README.md"}'},
            },
          ],
        },
      },
    ],
    usage: {prompt_tokens: 12},
  });
});
