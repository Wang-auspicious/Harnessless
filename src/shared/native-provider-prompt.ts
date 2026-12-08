export interface NativeProviderQuestion {
  readonly inputType?: 'text' | 'number';
  readonly required?: boolean;
  readonly question: string;
  readonly header?: string;
  readonly multiSelect: boolean;
  readonly allowsOther: boolean;
  readonly options: readonly {label: string; description?: string}[];
}

export type NativeProviderPromptStatus =
  | 'pending'
  | 'answered'
  | 'cancelled'
  | 'expired'
  | 'worker-ended'
  | 'terminal-only';

export interface NativeTerminalSnapshot {
  readonly output: string;
  readonly offset: number;
  readonly reset: boolean;
  readonly closed: boolean;
}

export interface NativeProviderPrompt {
  readonly provider?: 'claude' | 'codex' | 'pi';
  readonly source?: 'terminal' | 'host';
  readonly expiresAt?: string;
  readonly answeredBy?: 'person' | 'coordinator' | 'terminal';
  readonly id: string;
  readonly sessionId?: string;
  readonly toolUseId?: string;
  readonly toolName: string;
  readonly title: string;
  readonly detail?: string;
  readonly status: NativeProviderPromptStatus;
  readonly unsupportedReason?: string;
  readonly mcpElicitation?: boolean;
  readonly personOnly?: boolean;
  readonly decision?: 'allow' | 'deny' | 'answer';
  readonly questions: readonly NativeProviderQuestion[];
}

export type NativeProviderAnswer =
  | {readonly action: 'allow' | 'deny' | 'cancel'}
  | {
      readonly action: 'answer';
      readonly answers: readonly {selected: readonly number[]; other: string}[];
    };

export function providerRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function parseNativeProviderAnswer(
  value: unknown,
): NativeProviderAnswer {
  const {action, answers} = providerRecord(value);
  if (action === 'allow' || action === 'deny' || action === 'cancel')
    return {action};
  if (action !== 'answer' || !Array.isArray(answers) || answers.length > 32)
    throw new Error('Invalid provider reply.');
  return {
    action,
    answers: answers.map(entry => {
      const {selected, other} = providerRecord(entry);
      if (
        !Array.isArray(selected) ||
        selected.length > 32 ||
        !selected.every(index => Number.isSafeInteger(index) && index >= 0) ||
        typeof other !== 'string' ||
        other.length > 16_384
      )
        throw new Error('Invalid provider question answer.');
      return {selected, other};
    }),
  };
}
