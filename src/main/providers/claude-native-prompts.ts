import {randomUUID} from 'node:crypto';
import {
  providerRecord,
  type NativeProviderAnswer,
  type NativeProviderPrompt,
  type NativeProviderPromptStatus,
  type NativeProviderQuestion,
} from '../../shared/native-provider-prompt.ts';
import {
  forgetNativeProviderPrompt,
  registerNativeProviderPrompt,
  questionSelections,
} from './native-provider-prompts.ts';

function nonempty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function readQuestions(value: unknown): readonly NativeProviderQuestion[] {
  if (!Array.isArray(value)) return [];
  const questions = value.flatMap((item: unknown) => {
    const {question, header, multiSelect, options} = providerRecord(item);
    if (
      typeof question !== 'string' ||
      !question.trim() ||
      !Array.isArray(options)
    )
      return [];
    return [
      {
        question,
        header: nonempty(header),
        multiSelect: multiSelect === true,
        allowsOther: true,
        options: options.flatMap((option: unknown) => {
          const {label, description} = providerRecord(option);
          return typeof label === 'string' && label.trim()
            ? [{label, description: nonempty(description)}]
            : [];
        }),
      },
    ];
  });
  return questions.length === value.length ? questions : [];
}

function questionAnswer(
  questions: readonly NativeProviderQuestion[],
  answers: Extract<NativeProviderAnswer, {action: 'answer'}>['answers'],
): Record<string, string | string[]> {
  if (!questions.length || answers.length !== questions.length)
    throw new Error('The answers do not match the Claude request.');
  return Object.fromEntries(
    questionSelections(questions, answers).flatMap((selected, index) => {
      const question = questions[index]!;
      return selected.length
        ? [[question.question, question.multiSelect ? selected : selected[0]!]]
        : [];
    }),
  );
}

export class ClaudeNativePrompts {
  private readonly pending = new Map<string, NativeProviderPrompt>();
  private readonly byToolUse = new Map<string, NativeProviderPrompt>();
  private readonly write: (message: string) => boolean;
  private readonly publish: (prompt: NativeProviderPrompt) => void;
  private readonly onWaiting: (waiting: boolean) => void;

  constructor(
    write: (message: string) => boolean,
    publish: (prompt: NativeProviderPrompt) => void,
    onWaiting: (waiting: boolean) => void,
  ) {
    this.write = write;
    this.publish = publish;
    this.onWaiting = onWaiting;
  }

  private settle(
    requestId: string,
    status: NativeProviderPromptStatus,
    decision?: NativeProviderPrompt['decision'],
  ): void {
    const prompt = this.pending.get(requestId);
    if (!prompt) return;
    this.pending.delete(requestId);
    forgetNativeProviderPrompt(prompt.id);
    if (!this.pending.size) this.onWaiting(false);
    const receipt = {...prompt, status, decision};
    if (prompt.toolUseId) this.byToolUse.set(prompt.toolUseId, receipt);
    this.publish(receipt);
  }

  close(): void {
    for (const request of this.pending.keys())
      this.settle(request, 'worker-ended');
    this.byToolUse.clear();
  }

  observe(frame: unknown, sessionId: string | undefined): void {
    const {type, request_id, request, message} = providerRecord(frame);
    if (type === 'user') {
      const {content} = providerRecord(message);
      if (Array.isArray(content)) {
        for (const raw of content) {
          const block = providerRecord(raw);
          if (
            block.type !== 'tool_result' ||
            typeof block.tool_use_id !== 'string'
          )
            continue;
          const prior = this.byToolUse.get(block.tool_use_id);
          this.byToolUse.delete(block.tool_use_id);
          if (!prior || prior.status !== 'cancelled') continue;
          const copy =
            typeof block.content === 'string'
              ? block.content
              : Array.isArray(block.content)
                ? block.content
                    .map(part => providerRecord(part).text ?? '')
                    .join('')
                : '';
          if (
            block.is_error === true &&
            copy.includes('denied by a built-in Claude Code safety check')
          )
            this.publish({...prior, status: 'expired'});
        }
      }
    }
    if (typeof request_id !== 'string') return;
    if (type === 'control_cancel_request') {
      this.settle(request_id, 'cancelled');
      return;
    }
    if (type !== 'control_request' || this.pending.has(request_id)) return;
    const data = providerRecord(request);
    if (data.subtype === 'elicitation') {
      this.reply(request_id, {action: 'cancel'});
      return;
    }
    if (data.subtype !== 'can_use_tool') return;
    const toolName = nonempty(data.tool_name);
    const toolUseId = nonempty(data.tool_use_id);
    const input = providerRecord(data.input);
    const questions =
      toolName === 'AskUserQuestion' ? readQuestions(input.questions) : [];
    if (
      !toolName ||
      !data.input ||
      (toolName === 'AskUserQuestion' && !questions.length)
    ) {
      this.reply(request_id, {
        behavior: 'deny',
        message: 'Invalid Claude permission request.',
        toolUseID: toolUseId,
      });
      return;
    }
    const detail =
      nonempty(input.command) ??
      nonempty(input.file_path) ??
      nonempty(data.blocked_path) ??
      nonempty(input.plan);
    const prompt: NativeProviderPrompt = {
      id: randomUUID(),
      sessionId,
      toolUseId,
      toolName,
      title:
        nonempty(data.description) ?? nonempty(data.display_name) ?? toolName,
      detail,
      status: 'pending',
      questions,
    };
    const wasWaiting = this.pending.size > 0;
    this.pending.set(request_id, prompt);
    registerNativeProviderPrompt(prompt.id, answer => {
      if (answer.action === 'cancel')
        throw new Error('Claude requires an explicit reply.');
      if (answer.action === 'allow' && questions.length)
        throw new Error('Claude is waiting for answers to its questions.');
      const response =
        answer.action === 'deny'
          ? {
              behavior: 'deny',
              message: questions.length
                ? 'The user dismissed these questions without answering. End your turn and wait for them.'
                : 'User denied this action.',
              toolUseID: toolUseId,
            }
          : {
              behavior: 'allow',
              updatedInput:
                answer.action === 'answer'
                  ? {
                      ...input,
                      answers: questionAnswer(questions, answer.answers),
                    }
                  : input,
              toolUseID: toolUseId,
            };
      if (!this.reply(request_id, response))
        throw new Error('Claude is no longer accepting replies.');
      this.settle(request_id, 'answered', answer.action);
    });
    if (!wasWaiting) this.onWaiting(true);
    this.publish(prompt);
  }

  private reply(requestId: string, response: unknown): boolean {
    return this.write(
      JSON.stringify({
        type: 'control_response',
        response: {subtype: 'success', request_id: requestId, response},
      }) + '\n',
    );
  }
}
