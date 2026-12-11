import {useState} from 'react';
import type {
  NativeProviderAnswer,
  NativeProviderPrompt,
} from '../../../../../shared/native-provider-prompt.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {NativeChatApprovalCard} from './NativeChatApprovalCard.tsx';
import {NativeChatApprovalOption} from './NativeChatApprovalOption.tsx';
import './native-provider-prompt.css';

export function NativeProviderPromptCard({
  prompt,
  language,
}: {
  prompt: NativeProviderPrompt;
  language: StudioLang;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answers, setAnswers] = useState(() =>
    prompt.questions.map(() => ({selected: [] as number[], other: ''})),
  );

  async function reply(answer: NativeProviderAnswer): Promise<boolean> {
    const send = window.harnessless?.answerNativeProviderPrompt;
    if (!send || busy) return false;
    setBusy(true);
    setError('');
    try {
      await send(prompt.id, answer);
      return true;
    } catch (cause) {
      setError(
        (cause instanceof Error ? cause.message : String(cause)).replace(
          /^Error invoking remote method '[^']+': (?:Error: )?/,
          '',
        ),
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!prompt.questions.length) {
    return (
      <div
        className="native-provider-prompt"
        data-testid="native-provider-prompt-card"
      >
        <NativeChatApprovalCard
          title={prompt.title}
          detail={prompt.detail ?? prompt.toolName}
          language={language}
          busy={busy}
          memoryKey={prompt.id}
          expiresAt={prompt.expiresAt}
          options={[
            ...(prompt.unsupportedReason
              ? []
              : [
                  {
                    label:
                      prompt.toolName === 'bot_model_change'
                        ? t(language, '同意切换', 'Approve change')
                        : t(language, '允许一次', 'Allow once'),
                    choose: () => reply({action: 'allow'}),
                  },
                ]),
            {
              label: t(language, '拒绝', 'Deny'),
              choose: () => reply({action: 'deny'}),
            },
            ...(prompt.mcpElicitation
              ? [
                  {
                    label: t(language, '取消', 'Cancel'),
                    choose: () => reply({action: 'cancel'}),
                  },
                ]
              : []),
          ]}
        />
        {prompt.personOnly && prompt.source === 'terminal' && (
          <div className="text-xs text-muted-foreground">
            {t(
              language,
              'Claude 只允许本人在终端批准',
              'Claude only allows a person at the terminal to approve',
            )}
          </div>
        )}
        {error && (
          <div role="alert" className="mp-subagent-stopped-note">
            {error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="native-provider-prompt"
      data-testid="native-provider-prompt-card"
    >
      <form
        className="native-provider-questions text-sm"
        aria-label={prompt.title}
        onSubmit={e => {
          e.preventDefault();
          void reply({action: 'answer', answers});
        }}
      >
        {prompt.mcpElicitation && (
          <div>
            {prompt.title}
            <p>{prompt.detail}</p>
          </div>
        )}
        {prompt.questions.map((question, index) => (
          <fieldset key={index} disabled={busy}>
            <legend className="font-semibold">{question.question}</legend>
            {question.header && (
              <div className="text-xs text-muted-foreground">
                {question.header}
              </div>
            )}
            {question.options.map((option, choice) => (
              <label
                key={choice}
                className="native-provider-choice flex items-start gap-2 rounded-md hover:bg-accent"
              >
                <input
                  type={question.multiSelect ? 'checkbox' : 'radio'}
                  required={question.required && !question.multiSelect}
                  name={prompt.id + '-' + index}
                  checked={answers[index]?.selected.includes(choice)}
                  onChange={e => {
                    const checked = e.target.checked;
                    setAnswers(current =>
                      current.map((answer, position) =>
                        position !== index
                          ? answer
                          : {
                              selected: question.multiSelect
                                ? checked
                                  ? [...answer.selected, choice]
                                  : answer.selected.filter(
                                      item => item !== choice,
                                    )
                                : [choice],
                              other: question.multiSelect ? answer.other : '',
                            },
                      ),
                    );
                  }}
                />
                <span>
                  {option.label}
                  {option.description && (
                    <span className="native-provider-choice-description text-xs text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
              </label>
            ))}
            {question.allowsOther && (
              <input
                required={question.required}
                type={question.inputType}
                step={question.inputType === 'number' ? 'any' : undefined}
                aria-label={
                  question.inputType
                    ? question.question
                    : t(language, '其他答案', 'Other answer')
                }
                placeholder={t(language, '其他', 'Other')}
                className="native-provider-other w-full rounded-md border border-input bg-background py-1"
                value={answers[index]?.other ?? ''}
                onChange={e => {
                  const other = e.target.value;
                  setAnswers(current =>
                    current.map((answer, position) =>
                      position !== index
                        ? answer
                        : {
                            other,
                            selected: question.multiSelect
                              ? answer.selected
                              : [],
                          },
                    ),
                  );
                }}
              />
            )}
          </fieldset>
        ))}
        <div className="native-provider-actions flex gap-2">
          {prompt.mcpElicitation && (
            <NativeChatApprovalOption
              label={t(language, '拒绝', 'Deny')}
              primary={false}
              urlRequest={false}
              quiet
              disabled={busy}
              sending={false}
              onClick={() => void reply({action: 'deny'})}
            />
          )}
          <NativeChatApprovalOption
            label={t(language, '关闭', 'Dismiss')}
            primary={false}
            urlRequest={false}
            quiet
            disabled={busy}
            sending={false}
            onClick={() =>
              void reply({action: prompt.mcpElicitation ? 'cancel' : 'deny'})
            }
          />
          <button
            type="submit"
            disabled={busy}
            className="native-provider-submit rounded-md bg-primary px-3 py-1 text-primary-foreground"
          >
            {t(language, '提交答案', 'Submit answers')}
          </button>
        </div>
        {error && (
          <div role="alert" className="text-xs">
            {error}
          </div>
        )}
      </form>
    </div>
  );
}

export function NativeProviderPromptReceipt({
  prompt,
  language,
}: {
  prompt: NativeProviderPrompt;
  language: StudioLang;
}) {
  const provider =
    prompt.source === 'host'
      ? 'Harnessless'
      : prompt.provider === 'codex'
        ? 'Codex'
        : prompt.provider === 'pi'
          ? 'Pi'
          : 'Claude';
  const status =
    prompt.status === 'answered'
      ? prompt.toolName === 'bot_model_change'
        ? prompt.decision === 'allow'
          ? t(language, '已同意切换', 'Model change approved')
          : t(language, '已拒绝切换', 'Model change declined')
        : prompt.decision === 'deny'
          ? t(language, `已向 ${provider} 拒绝`, `Denial sent to ${provider}`)
          : prompt.decision === 'allow'
            ? t(
                language,
                `已向 ${provider} 发送一次许可`,
                `One-time permission sent to ${provider}`,
              )
            : t(
                language,
                `已向 ${provider} 提交答案`,
                `Answers sent to ${provider}`,
              )
      : prompt.status === 'expired'
        ? t(language, `${provider} 请求已超时`, `${provider} request expired`)
        : prompt.status === 'cancelled'
          ? t(
              language,
              `${provider} 请求已取消`,
              `${provider} request cancelled`,
            )
          : prompt.status === 'terminal-only'
            ? t(
                language,
                '请在 Claude 终端答复',
                'Continue in the Claude terminal',
              )
            : t(
                language,
                '线程已结束，请求已关闭',
                'Thread ended. Request closed.',
              );
  return (
    <div
      className="native-provider-receipt"
      data-native-prompt-status={prompt.status}
    >
      {status}
      {prompt.answeredBy === 'terminal'
        ? ' · ' + t(language, '终端答复', 'Terminal response')
        : prompt.answeredBy === 'coordinator'
          ? ' · ' + t(language, '协调器代答', 'Coordinator response')
          : ''}
      {' · ' + prompt.title}
    </div>
  );
}
