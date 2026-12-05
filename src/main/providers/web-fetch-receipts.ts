import {
  readWebFetchInput,
  type WebFetchInput,
} from '../../shared/web-fetch-input.ts';
import type {CliToolTraceItem} from './local-cli-discovery.ts';
import type {PostAttachment} from '../../shared/v4-types.ts';

export interface WebFetchCall {
  readonly id: string;
  readonly input: WebFetchInput;
  readonly status: 'running' | 'done' | 'failed';
  readonly output?: string;
}
export function webFetchAttachment(call: WebFetchCall): PostAttachment {
  return {
    id: 'fetch-' + call.id,
    kind: 'tool_trace',
    title: 'WebFetch',
    traceMode: 'compact',
    traceStatus: call.status === 'running' ? 'running' : 'done',
    traceSteps: [
      {
        id: call.id,
        label: 'WebFetch',
        kind: 'tool',
        webFetch: call.input,
        status: call.status,
        detail: call.output,
      },
    ],
  };
}
/** A provider result refers to its original tool input by tool_use_id. */
export class WebFetchReceipts {
  private readonly inputs = new Map<string, WebFetchInput>();
  private readonly publish?: (call: WebFetchCall) => void;
  readonly traces = new Map<string, CliToolTraceItem>();

  constructor(publish?: (call: WebFetchCall) => void) {
    this.publish = publish;
  }
  observe(event: {type?: unknown; message?: {content?: unknown}}) {
    const blocks = event.message?.content;
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (
        event.type === 'assistant' &&
        block?.type === 'tool_use' &&
        block.name === 'WebFetch' &&
        typeof block.id === 'string'
      ) {
        const input = readWebFetchInput(block.name, block.input);
        if (input && !this.inputs.has(block.id)) {
          this.inputs.set(block.id, input);
          this.publish?.({id: block.id, input, status: 'running'});
        }
      } else if (event.type === 'user' && block?.type === 'tool_result') {
        const input = this.inputs.get(block.tool_use_id);
        if (!input || this.traces.has(block.tool_use_id)) continue;
        const summary =
          typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content
                  .filter(
                    (part: {type?: unknown; text?: unknown}) =>
                      part?.type === 'text' && typeof part.text === 'string',
                  )
                  .map((part: {text: string}) => part.text)
                  .join('\n')
              : '';
        const id = block.tool_use_id,
          ok = block.is_error !== true;
        this.traces.set(id, {
          callId: id,
          toolName: 'WebFetch',
          webFetch: input,
          summary,
          ok,
        });
        this.publish?.({
          id,
          input,
          output: summary,
          status: ok ? 'done' : 'failed',
        });
      }
    }
  }
}
