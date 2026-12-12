import {randomUUID} from 'node:crypto';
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
    sourceLabel: prompt.source === 'host' ? 'Harnessless' : 'Codex',
    vendorBrand: prompt.source === 'host' ? 'master' : 'codex',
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

export function askHostPermission(
  sessionId: string,
  root: string,
  toolName: string,
  args: Record<string, unknown>,
  publish: (p: NativeProviderPrompt) => void,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const prompt: NativeProviderPrompt = {
    id: randomUUID(),
    sessionId,
    source: 'host',
    title: 'Harnessless · ' + toolName,
    toolName,
    detail: [root, sessionId, JSON.stringify(args, null, 2)].join('\n'),
    status: 'pending',
    mcpElicitation: true,
    questions: [],
    expiresAt: new Date(Date.now() + 90_000).toISOString(),
  };
  return waitForHostAnswer(prompt, publish, signal, answer => {
    if (answer.action === 'answer')
      throw Error('Expected a permission decision');
    return answer.action;
  });
}

export function askBotModelChange(
  sessionId: string,
  title: string,
  detail: string,
  publish: (prompt: NativeProviderPrompt) => void,
  signal?: AbortSignal,
): Promise<void> {
  return waitForHostAnswer(
    {
      id: randomUUID(),
      sessionId,
      source: 'host',
      personOnly: true,
      title,
      detail,
      toolName: 'bot_model_change',
      status: 'pending',
      mcpElicitation: true,
      questions: [],
      expiresAt: new Date(Date.now() + 90_000).toISOString(),
    },
    publish,
    signal,
    answer => {
      if (answer.action === 'answer')
        throw new Error('Expected a model change decision');
      return answer.action;
    },
  );
}

export function askSpecSignoff(
  sessionId: string,
  changeId: string,
  reviewSummary: string,
  publish: (p: NativeProviderPrompt) => void,
  signal?: AbortSignal,
) {
  const prompt: NativeProviderPrompt = {
    id: randomUUID(),
    sessionId,
    source: 'host',
    personOnly: true,
    title: '规格冻结确认',
    toolName: 'spec_signoff',
    status: 'pending',
    expiresAt: new Date(Date.now() + 90_000).toISOString(),
    questions: [
      {
        question: `是否批准冻结 ${changeId} 的本次评审版本？`,
        header: reviewSummary,
        multiSelect: false,
        allowsOther: false,
        required: true,
        options: [
          {
            label: '批准此版本',
            description: '继续冻结并将已审任务交给开发编排。',
          },
          {label: '暂不批准', description: '保留草稿与审校记录。'},
        ],
      },
    ],
  };
  return waitForHostAnswer(prompt, publish, signal, answer => {
    if (answer.action === 'cancel' || answer.action === 'deny')
      return answer.action;
    if (
      answer.action !== 'answer' ||
      answer.answers.length !== 1 ||
      answer.answers[0]?.other ||
      answer.answers[0]?.selected.length !== 1
    )
      throw Error('Select a sign-off option.');
    const choice = answer.answers[0].selected[0];
    if (choice !== 0 && choice !== 1) throw Error('Invalid sign-off option.');
    return choice === 0 ? 'allow' : 'deny';
  });
}

function waitForHostAnswer(
  prompt: NativeProviderPrompt,
  publish: (p: NativeProviderPrompt) => void,
  signal: AbortSignal | undefined,
  read: (answer: NativeProviderAnswer) => 'allow' | 'deny' | 'cancel',
): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const finish = (
      status: NativeProviderPrompt['status'],
      decision?: 'allow' | 'deny',
    ) => {
      forgetNativeProviderPrompt(prompt.id);
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      publish({
        ...prompt,
        status,
        decision,
        ...(status === 'answered' ? {answeredBy: 'person' as const} : {}),
      });
      if (decision === 'allow') resolve();
      else if (status === 'expired' && !prompt.personOnly)
        reject(
          new Error(
            prompt.title +
              ': approval expired before execution. Check project authorization and retry this operation.',
          ),
        );
      else reject(new Error(prompt.title + ': ' + (decision ?? status)));
    };
    const abort = () => finish('worker-ended');
    const timer = setTimeout(() => finish('expired'), 90_000);
    timer.unref?.();
    registerNativeProviderPrompt(prompt.id, answer => {
      const choice = read(answer);
      if (choice === 'cancel') finish('cancelled');
      else finish('answered', choice);
    });
    signal?.addEventListener('abort', abort, {once: true});
    publish(prompt);
  });
}
