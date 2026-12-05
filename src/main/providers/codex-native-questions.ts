import {randomUUID} from 'node:crypto';
import {
  providerRecord,
  type NativeProviderPrompt,
} from '../../shared/native-provider-prompt.ts';
import {
  forgetNativeProviderPrompt,
  questionSelections,
  registerNativeProviderPrompt,
} from './native-provider-prompts.ts';

export class CodexNativeQuestions {
  private readonly pending = new Map<number | string, NativeProviderPrompt>();
  private readonly publish: (prompt: NativeProviderPrompt) => void;
  private readonly waiting: (active: boolean) => void;

  constructor(
    publish: (prompt: NativeProviderPrompt) => void,
    waiting: (active: boolean) => void,
  ) {
    this.publish = publish;
    this.waiting = waiting;
  }

  receive(
    id: number | string,
    input: unknown,
    respond: (body: object) => void,
    interrupt: () => void,
  ): boolean {
    if (this.pending.has(id)) return true;
    const {threadId, itemId, questions} = providerRecord(input);
    if (!Array.isArray(questions) || !questions.length || questions.length > 32)
      return false;
    const rows = questions.flatMap(value => {
      const {id, question, header, options, isOther} = providerRecord(value);
      if (
        typeof id !== 'string' ||
        typeof question !== 'string' ||
        !question.trim()
      )
        return [];
      return [
        {
          id,
          question,
          header: typeof header === 'string' ? header : undefined,
          multiSelect: false,
          allowsOther:
            isOther === true || !Array.isArray(options) || options.length === 0,
          options: Array.isArray(options)
            ? options.flatMap(option => {
                const {label, description} = providerRecord(option);
                return typeof label === 'string'
                  ? [
                      {
                        label,
                        description:
                          typeof description === 'string'
                            ? description
                            : undefined,
                      },
                    ]
                  : [];
              })
            : [],
        },
      ];
    });
    if (
      rows.length !== questions.length ||
      new Set(rows.map(q => q.id)).size !== rows.length
    )
      return false;
    const prompt: NativeProviderPrompt = {
      id: randomUUID(),
      provider: 'codex',
      toolName: 'request_user_input',
      sessionId: typeof threadId === 'string' ? threadId : undefined,
      toolUseId: typeof itemId === 'string' ? itemId : undefined,
      title: rows[0]!.header || rows[0]!.question,
      status: 'pending',
      questions: rows,
    };
    const hadPrompt = this.pending.size > 0;
    this.pending.set(id, prompt);
    registerNativeProviderPrompt(prompt.id, answer => {
      if (answer.action === 'deny') {
        interrupt();
        this.settle(id, 'cancelled');
        return;
      }
      if (answer.action !== 'answer')
        throw new Error('Codex is waiting for question answers.');
      if (
        answer.answers.some(
          (given, index) => given.other.trim() && !rows[index]?.allowsOther,
        )
      )
        throw new Error(
          'This Codex question does not accept a free-text answer.',
        );
      const selected = questionSelections(rows, answer.answers);
      if (selected.some(answer => answer.length !== 1))
        throw new Error('Codex requires an answer to each question.');
      respond({
        answers: Object.fromEntries(
          rows.map((q, index) => [q.id, {answers: selected[index]}]),
        ),
      });
      this.settle(id, 'answered');
    });
    if (!hadPrompt) this.waiting(true);
    this.publish(prompt);
    return true;
  }

  settle(
    id: number | string,
    status: 'cancelled' | 'answered' | 'worker-ended',
  ): void {
    const prompt = this.pending.get(id);
    if (!prompt) return;
    this.pending.delete(id);
    forgetNativeProviderPrompt(prompt.id);
    this.publish({
      ...prompt,
      status,
      decision: status === 'answered' ? 'answer' : undefined,
    });
    if (!this.pending.size) this.waiting(false);
  }

  close(): void {
    for (const id of this.pending.keys()) this.settle(id, 'worker-ended');
  }
}
