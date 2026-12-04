import type {PostAttachment, ShellToolTrace} from '../../shared/v4-types.ts';

export interface ShellCall {
  readonly id: string;
  readonly toolName: string;
  readonly shell: ShellToolTrace;
  readonly state: 'running' | 'done' | 'failed';
}

type TraceEvent = Record<string, unknown>;

interface PendingShellResult {
  readonly state: 'done' | 'failed';
  readonly output?: string;
  readonly toolUseResult?: ShellToolTrace['toolUseResult'];
}

const SHELL_TOOL_NAMES = new Set([
  'bash',
  'bashtool',
  'powershell',
  'pwsh',
  'cmd',
  'shell',
  'exec_command',
  'run_command',
]);

function asObj(val: unknown): TraceEvent | undefined {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as TraceEvent)
    : undefined;
}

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

function extractTextOutput(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = content
      .map(block => asObj(block))
      .filter((block): block is TraceEvent =>
        Boolean(
          block && block.type === 'text' && typeof block.text === 'string',
        ),
      )
      .map(block => block.text as string);
    return parts.length > 0 ? parts.join('\n') : undefined;
  }
  return undefined;
}

function extractCommandString(args: TraceEvent | undefined): string | null {
  if (!args) return null;
  for (const key of ['command', 'cmd', 'CommandLine', 'script']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) return val;
  }
  return null;
}

/** Pair provider call IDs with their terminal results, preserving multiline output and out-of-order arrivals. */
export class ShellToolCalls {
  readonly calls = new Map<string, ShellCall>();
  private readonly pendingResults = new Map<string, PendingShellResult>();
  readonly publish?: (calls: readonly ShellCall[]) => void;

  constructor(publish?: (calls: readonly ShellCall[]) => void) {
    this.publish = publish;
  }

  settleOrphanedCalls(
    reason = 'Process exited before tool result arrived',
  ): number {
    let settled = 0;
    for (const [id, call] of this.calls.entries()) {
      if (call.state !== 'running') continue;
      this.calls.set(id, {
        ...call,
        state: 'failed',
        shell: {
          ...call.shell,
          output: call.shell.output
            ? `${call.shell.output}\n[${reason}]`
            : `[${reason}]`,
        },
      });
      settled += 1;
    }
    this.pendingResults.clear();
    if (settled > 0) {
      this.publish?.([...this.calls.values()]);
    }
    return settled;
  }

  observe(event: TraceEvent): void {
    let changed = false;
    const save = (call: ShellCall) => {
      this.calls.set(call.id, call);
      changed = true;
    };

    const start = (
      id: unknown,
      name: unknown,
      args: TraceEvent | undefined,
    ) => {
      if (typeof id !== 'string' || typeof name !== 'string') return;
      if (!SHELL_TOOL_NAMES.has(name.toLowerCase())) return;
      const command = extractCommandString(args);
      if (!command) return;

      const pending = this.pendingResults.get(id);
      if (pending) this.pendingResults.delete(id);

      save({
        id,
        toolName: name,
        state: pending ? pending.state : 'running',
        shell: {
          command,
          description:
            typeof args?.description === 'string'
              ? args.description
              : undefined,
          runInBackground: args?.run_in_background === true,
          ...(pending?.output !== undefined ? {output: pending.output} : {}),
          ...(pending?.toolUseResult !== undefined
            ? {toolUseResult: pending.toolUseResult}
            : {}),
        },
      });
    };

    const finishOrBuffer = (
      id: unknown,
      state: 'done' | 'failed',
      out: string | undefined,
      toolUseResult?: ShellToolTrace['toolUseResult'],
    ) => {
      if (typeof id !== 'string' || !id) return;
      const existing = this.calls.get(id);
      if (!existing) {
        this.pendingResults.set(id, {state, output: out, toolUseResult});
        return;
      }
      save({
        ...existing,
        state,
        shell: {
          ...existing.shell,
          output: out ?? existing.shell.output,
          ...(toolUseResult !== undefined ? {toolUseResult} : {}),
        },
      });
    };

    const message = asObj(event.message);
    const content = Array.isArray(message?.content) ? message.content : null;

    if (event.type === 'assistant' && content) {
      for (const rawBlock of content) {
        const block = asObj(rawBlock);
        if (block?.type === 'tool_use') {
          start(block.id, block.name, asObj(block.input));
        }
      }
    } else if (event.type === 'user' && content) {
      const rawResult = asObj(event.tool_use_result);
      const toolUseResult = rawResult
        ? {
            gitOperation:
              typeof rawResult.gitOperation === 'string'
                ? rawResult.gitOperation
                : undefined,
            returnCodeInterpretation:
              typeof rawResult.returnCodeInterpretation === 'string'
                ? rawResult.returnCodeInterpretation
                : undefined,
          }
        : undefined;
      for (const rawBlock of content) {
        const block = asObj(rawBlock);
        if (block?.type !== 'tool_result') continue;
        finishOrBuffer(
          block.tool_use_id,
          block.is_error ? 'failed' : 'done',
          extractTextOutput(block.content),
          toolUseResult,
        );
      }
    } else {
      const item = asObj(event.item);
      if (
        item?.type === 'command_execution' &&
        typeof item.id === 'string' &&
        typeof item.command === 'string'
      ) {
        const exitCode =
          typeof item.exit_code === 'number' ? item.exit_code : undefined;
        const failed =
          item.status === 'failed' ||
          (exitCode !== undefined && exitCode !== 0);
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
            description:
              typeof item.description === 'string'
                ? item.description
                : undefined,
            output:
              typeof item.aggregated_output === 'string'
                ? item.aggregated_output
                : undefined,
            exitCode,
          },
        });
      } else if (event.type === 'tool_execution_start') {
        start(event.toolCallId, event.toolName, asObj(event.args));
      } else if (
        event.type === 'tool_execution_end' ||
        event.type === 'tool_execution_update'
      ) {
        const resultObj = asObj(event.result ?? event.partialResult);
        const textOut = extractTextOutput(resultObj?.content);
        if (event.type === 'tool_execution_update') {
          const call =
            typeof event.toolCallId === 'string'
              ? this.calls.get(event.toolCallId)
              : undefined;
          if (call) {
            save({
              ...call,
              state: 'running',
              shell: {
                ...call.shell,
                output: textOut ?? call.shell.output,
              },
            });
          }
        } else {
          finishOrBuffer(
            event.toolCallId,
            event.isError ? 'failed' : 'done',
            textOut,
          );
        }
      }
    }

    if (changed) this.publish?.([...this.calls.values()]);
  }
}
