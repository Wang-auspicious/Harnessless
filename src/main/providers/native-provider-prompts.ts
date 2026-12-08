import type {
  NativeProviderAnswer,
  NativeProviderPrompt,
} from '../../shared/native-provider-prompt.ts';

import type {InboxItemRecord} from '../../shared/workspace-suite-types.ts';

type Respond = (answer: NativeProviderAnswer) => void | Promise<void>;

const inbox = new Map<string, InboxItemRecord>();

export function projectNativePromptToInbox(
  prompt: NativeProviderPrompt,
  sessionId: string,
): void {
  if (
    !prompt.mcpElicitation ||
    prompt.status !== 'pending' ||
    !prompts.has(prompt.id)
  )
    return;
  inbox.set(prompt.id, {
    id: prompt.id,
    sessionId,
    category: 'approvals',
    severity: 'normal',
    title: prompt.title,
    body: prompt.detail ?? '',
    sourceLabel: 'Codex',
    vendorBrand: 'codex',
    entityType: 'native_prompt',
    entityId: prompt.id,
    read: false,
    resolved: false,
    resolutionNote: null,
    createdAt: new Date().toISOString(),
    nativePrompt: prompt,
  });
}

export function pendingNativeInboxItems(): InboxItemRecord[] {
  return [...inbox.values()];
}

const prompts = new Map<string, Respond>();

export function registerNativeProviderPrompt(
  id: string,
  respond: Respond,
): void {
  prompts.set(id, respond);
}

export function forgetNativeProviderPrompt(id: string): void {
  inbox.delete(id);
  prompts.delete(id);
}

export function isNativeProviderPromptLive(id: string): boolean {
  return prompts.has(id);
}

export function answerNativeProviderPrompt(
  id: string,
  answer: NativeProviderAnswer,
): void | Promise<void> {
  const respond = prompts.get(id);
  if (!respond)
    throw new Error('The provider is no longer waiting for this request.');
  return respond(answer);
}

export function questionSelections(
  questions: NativeProviderPrompt['questions'],
  answers: Extract<NativeProviderAnswer, {action: 'answer'}>['answers'],
): readonly string[][] {
  if (answers.length !== questions.length)
    throw new Error('The answers do not match the provider request.');
  return questions.map((question, index) => {
    const answer = answers[index]!;
    const selected = [...new Set(answer.selected)].map(choice => {
      const item = question.options[choice];
      if (!item)
        throw new Error(
          'The selected option is not part of the provider request.',
        );
      return item.label;
    });
    const other = answer.other.trim();
    if (other) selected.push(other);
    if (!question.multiSelect && selected.length > 1)
      throw new Error('This question takes one answer.');
    return selected;
  });
}
