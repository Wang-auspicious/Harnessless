import type {PostAttachment, ShellToolTrace} from '../../shared/v4-types.ts';

export interface ShellCall {
  readonly id: string;
  readonly toolName: string;
  readonly shell: ShellToolTrace;
  readonly state: 'running' | 'done' | 'failed';
}

type Event = Record<string, any>;
export function shellAttachment(
  id: string,
  calls: readonly ShellCall[],
): PostAttachment {
  return {
    id,
    kind: 'tool_trace',
    title: 'Shell',
    traceMode: 'compact',
    traceStatus: calls.some(call => call.state === 'running')
      ? 'running'
      : 'done',
    traceSteps: calls.map(call => ({
      id: call.id,
      label: call.toolName,
      shell: call.shell,
      status: call.state,
      kind: 'tool',
    })),
  };
}
function output(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n');
  return undefined;
}

/** Pair provider call IDs with their terminal results, preserving multiline output. */
export class ShellToolCalls {
  readonly calls = new Map<string, ShellCall>();
  readonly publish?: (calls: readonly ShellCall[]) => void;
  constructor(publish?: (calls: readonly ShellCall[]) => void) {
    this.publish = publish;
  }

  observe(event: Event) {
    let changed = false;
    const save = (call: ShellCall) => {
      this.calls.set(call.id, call);
      changed = true;
    };
    const start = (id: unknown, name: unknown, args: Event | undefined) => {
      if (
        typeof id !== 'string' ||
        typeof name !== 'string' ||
        !['bash', 'bashtool', 'powershell', 'pwsh'].includes(
          name.toLowerCase(),
        ) ||
        typeof args?.command !== 'string'
      )
        return;
      save({
        id,
        toolName: name,
        state: 'running',
        shell: {
          command: args.command,
          description:
            typeof args.description === 'string' ? args.description : undefined,
          runInBackground: args.run_in_background === true,
        },
      });
    };
    if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content)
        if (block?.type === 'tool_use')
          start(block.id, block.name, block.input);
    } else if (event.type === 'user' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type !== 'tool_result') continue;
        const call = this.calls.get(block.tool_use_id);
        if (!call) continue;
        const result = event.tool_use_result;
        save({
          ...call,
          state: block.is_error ? 'failed' : 'done',
          shell: {
            ...call.shell,
            output: output(block.content),
            toolUseResult:
              result && typeof result === 'object'
                ? {
                    gitOperation: result.gitOperation,
                    returnCodeInterpretation:
                      typeof result.returnCodeInterpretation === 'string'
                        ? result.returnCodeInterpretation
                        : undefined,
                  }
                : undefined,
          },
        });
      }
    } else if (
      event.item?.type === 'command_execution' &&
      typeof event.item.id === 'string' &&
      typeof event.item.command === 'string'
    ) {
      const item = event.item;
      const exitCode =
        typeof item.exit_code === 'number' ? item.exit_code : undefined;
      const failed =
        item.status === 'failed' || (exitCode !== undefined && exitCode !== 0);
      save({
        id: item.id,
        toolName:
          /^(?:["']?[^\r\n]*?[\\/])?(?:pwsh|powershell)(?:\.exe)?["']?\s/i.test(
            item.command,
          )
            ? 'PowerShell'
            : 'Bash',
        state: failed
          ? 'failed'
          : event.type === 'item.completed' || item.status === 'completed'
            ? 'done'
            : 'running',
        shell: {
          command: item.command,
          description: typeof item.description === 'string' ? item.description : undefined,
          output:
            typeof item.aggregated_output === 'string'
              ? item.aggregated_output
              : undefined,
          exitCode,
        },
      });
    } else if (event.type === 'tool_execution_start') {
      start(event.toolCallId, event.toolName, event.args);
    } else if (
      event.type === 'tool_execution_end' ||
      event.type === 'tool_execution_update'
    ) {
      const call = this.calls.get(event.toolCallId);
      if (call)
        save({
          ...call,
          state:
            event.type === 'tool_execution_update'
              ? 'running'
              : event.isError
                ? 'failed'
                : 'done',
          shell: {
            ...call.shell,
            output:
              output((event.result ?? event.partialResult)?.content) ??
              call.shell.output,
          },
        });
    }
    if (changed) this.publish?.([...this.calls.values()]);
  }
}
