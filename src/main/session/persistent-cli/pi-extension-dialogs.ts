import {randomUUID} from 'node:crypto';
import {
  providerRecord,
  type NativeProviderAnswer,
  type NativeProviderPrompt,
  type NativeProviderPromptStatus,
} from '../../../shared/native-provider-prompt.ts';
import {
  forgetNativeProviderPrompt,
  questionSelections,
  registerNativeProviderPrompt,
} from '../../providers/native-provider-prompts.ts';

const NON_BLOCKING_EXTENSION_UI_METHODS = new Set([
  'notify',
  'setStatus',
  'setWidget',
  'setTitle',
  'set_editor_text',
]);

interface PendingPiDialog {
  readonly rpcId: string | number;
  readonly prompt: NativeProviderPrompt;
  readonly timer?: ReturnType<typeof setTimeout>;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/**
 * Safely bridges Pi `extension_ui_request` dialogs into NativeProviderPrompt
 * cards when a UI listener is attached, and automatically replies with
 * `{ cancelled: true }` whenever no listener is present, a dialog times out,
 * or the turn/process closes — preventing third-party Pi extensions from ever
 * hanging an agent session.
 */
export class PiExtensionDialogBridge {
  private readonly pending = new Map<string, PendingPiDialog>();
  private readonly sendFrame: (frame: Record<string, unknown>) => boolean;
  private publish?: (prompt: NativeProviderPrompt) => void;
  private onWaiting?: (waiting: boolean) => void;

  constructor(sendFrame: (frame: Record<string, unknown>) => boolean) {
    this.sendFrame = sendFrame;
  }

  attachTurn(options: {
    readonly publish?: (prompt: NativeProviderPrompt) => void;
    readonly onWaiting?: (waiting: boolean) => void;
  }): void {
    this.publish = options.publish;
    this.onWaiting = options.onWaiting;
  }

  detachTurn(): void {
    this.cancelAll('worker-ended');
    this.publish = undefined;
    this.onWaiting = undefined;
  }

  handleRequest(frame: Record<string, unknown>, sessionId?: string): boolean {
    if (frame.type !== 'extension_ui_request') return false;
    const rpcId = frame.id;
    const method = typeof frame.method === 'string' ? frame.method : '';

    if (NON_BLOCKING_EXTENSION_UI_METHODS.has(method)) {
      return true;
    }

    if (typeof rpcId !== 'string' && typeof rpcId !== 'number') {
      return true;
    }

    const title =
      readString(frame.title) ?? `Pi 扩展请求 (${method || 'dialog'})`;
    const message = readString(frame.message);
    const timeoutMs =
      typeof frame.timeout === 'number' &&
      Number.isFinite(frame.timeout) &&
      frame.timeout > 0
        ? frame.timeout
        : undefined;

    if (!this.publish) {
      this.sendFrame({
        type: 'extension_ui_response',
        id: rpcId,
        cancelled: true,
      });
      return true;
    }

    const promptId = randomUUID();
    const key = String(rpcId);
    let prompt: NativeProviderPrompt;
    let buildResponse: (
      answer: NativeProviderAnswer,
    ) => Record<string, unknown>;

    if (method === 'confirm') {
      prompt = {
        provider: 'pi',
        id: promptId,
        sessionId,
        toolName: 'extension_ui_confirm',
        title,
        detail: message,
        status: 'pending',
        questions: [],
      };
      buildResponse = answer => {
        if (answer.action === 'allow') return {confirmed: true};
        if (answer.action === 'deny') return {confirmed: false};
        return {cancelled: true};
      };
    } else if (method === 'select') {
      const rawOptions = Array.isArray(frame.options)
        ? frame.options.map(item => String(item ?? ''))
        : [];
      if (rawOptions.length === 0) {
        this.sendFrame({
          type: 'extension_ui_response',
          id: rpcId,
          cancelled: true,
        });
        return true;
      }
      prompt = {
        provider: 'pi',
        id: promptId,
        sessionId,
        toolName: 'extension_ui_select',
        title,
        detail: message,
        status: 'pending',
        questions: [
          {
            question: [title, message].filter(Boolean).join('\n\n'),
            multiSelect: false,
            allowsOther: false,
            options: rawOptions.map(label => ({
              label: label || 'Empty value',
            })),
          },
        ],
      };
      buildResponse = answer => {
        if (answer.action !== 'answer' || answer.answers.length !== 1) {
          return {cancelled: true};
        }
        const selected = questionSelections(
          prompt.questions,
          answer.answers,
        )[0];
        if (!selected?.length) return {cancelled: true};
        const chosenIndex = answer.answers[0]?.selected[0];
        const value =
          typeof chosenIndex === 'number' && chosenIndex < rawOptions.length
            ? rawOptions[chosenIndex]
            : selected[0];
        return {value};
      };
    } else if (method === 'input' || method === 'editor') {
      const placeholder = readString(frame.placeholder);
      const prefill = readString(frame.prefill);
      const detail = [
        message,
        placeholder ? `Hint: ${placeholder}` : undefined,
        prefill ? `Default: ${prefill}` : undefined,
      ]
        .filter(Boolean)
        .join('\n');
      prompt = {
        provider: 'pi',
        id: promptId,
        sessionId,
        toolName: `extension_ui_${method}`,
        title,
        detail: detail || undefined,
        status: 'pending',
        questions: [
          {
            question: [title, message].filter(Boolean).join('\n\n'),
            multiSelect: false,
            allowsOther: true,
            options: [],
          },
        ],
      };
      buildResponse = answer => {
        if (answer.action !== 'answer' || answer.answers.length !== 1) {
          return {cancelled: true};
        }
        return {value: answer.answers[0]?.other ?? ''};
      };
    } else {
      this.sendFrame({
        type: 'extension_ui_response',
        id: rpcId,
        cancelled: true,
      });
      return true;
    }

    const timer =
      timeoutMs && timeoutMs <= 2_147_483_647
        ? setTimeout(() => this.cancelOne(key, 'expired'), timeoutMs)
        : undefined;
    timer?.unref?.();

    this.pending.set(key, {rpcId, prompt, timer});
    this.onWaiting?.(true);

    registerNativeProviderPrompt(promptId, answer => {
      const active = this.pending.get(key);
      if (!active) return;
      if (answer.action === 'cancel')
        throw new Error('Pi requires an explicit reply.');
      this.cleanupEntry(key, active);
      const payload = buildResponse(answer);
      this.sendFrame({
        type: 'extension_ui_response',
        id: active.rpcId,
        ...payload,
      });
      const decision: NativeProviderPrompt['decision'] =
        answer.action === 'allow'
          ? 'allow'
          : answer.action === 'deny'
            ? 'deny'
            : 'answer';
      this.publish?.({
        ...active.prompt,
        status: 'answered',
        decision,
      });
    });

    this.publish(prompt);
    return true;
  }

  cancelAll(status: NativeProviderPromptStatus = 'cancelled'): void {
    for (const key of [...this.pending.keys()]) {
      this.cancelOne(key, status);
    }
  }

  private cancelOne(key: string, status: NativeProviderPromptStatus): void {
    const active = this.pending.get(key);
    if (!active) return;
    this.cleanupEntry(key, active);
    this.sendFrame({
      type: 'extension_ui_response',
      id: active.rpcId,
      cancelled: true,
    });
    this.publish?.({
      ...active.prompt,
      status,
    });
  }

  private cleanupEntry(key: string, entry: PendingPiDialog): void {
    if (entry.timer) clearTimeout(entry.timer);
    this.pending.delete(key);
    forgetNativeProviderPrompt(entry.prompt.id);
    if (this.pending.size === 0) {
      this.onWaiting?.(false);
    }
  }
}

const PI_SKIPPED_TOOL_HEAD =
  /^\{"type":"(tool_execution_(?:start|update|end))","toolCallId":"([^"\\]+)","toolName":"([^"\\]+)"/;
const PI_SKIPPED_MESSAGE_HEAD =
  /^\{"type":"(message_(?:start|end))","message":\{"role":"([A-Za-z]+)"/;
const PI_SKIPPED_RETRY_END_HEAD =
  /^\{"type":"auto_retry_end","success":(true|false)[,}]/;
const PI_SKIPPED_LIFECYCLE_HEAD =
  /^\{"type":"(turn_end|agent_end|agent_settled|compaction_end|auto_compaction_end)"(?=[,}])/;

/**
 * Extracts minimal lifecycle metadata from an oversized Pi JSONL record prefix
 * so huge tool outputs never stall turn completion or leave orphaned running tools.
 */
export function extractPiSkippedEvent(
  prefix: string,
): Record<string, unknown> | null {
  const lifecycle = PI_SKIPPED_LIFECYCLE_HEAD.exec(prefix);
  if (lifecycle) {
    return {type: lifecycle[1]};
  }
  const tool = PI_SKIPPED_TOOL_HEAD.exec(prefix);
  if (tool) {
    return {
      type: tool[1],
      toolCallId: tool[2],
      toolName: tool[3],
      result: {
        content: [
          {
            type: 'text',
            text: '[Output omitted: exceeded JSONL line buffer limit]',
          },
        ],
      },
      isError: false,
    };
  }
  const message = PI_SKIPPED_MESSAGE_HEAD.exec(prefix);
  if (message) {
    return {
      type: message[1],
      message: {role: message[2], content: []},
    };
  }
  const retry = PI_SKIPPED_RETRY_END_HEAD.exec(prefix);
  if (retry) {
    return {
      type: 'auto_retry_end',
      success: retry[1] === 'true',
    };
  }
  const generic = providerRecord(null);
  void generic;
  return null;
}
