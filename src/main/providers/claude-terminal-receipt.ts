import type {NativeProviderPrompt} from '../../shared/native-provider-prompt.ts';

export interface ClaudeTerminalToolResult {
  readonly error: boolean;
  readonly text: string;
}

export interface ClaudeTerminalDecision {
  readonly decision: 'allow' | 'deny';
  readonly by: 'person' | 'coordinator';
  readonly reason: string;
}

export function claudeTerminalReceipt(
  result: ClaudeTerminalToolResult | undefined,
  offered?: ClaudeTerminalDecision,
): Pick<NativeProviderPrompt, 'status' | 'decision' | 'answeredBy'> {
  if (!result) return {status: 'worker-ended'};
  if (
    result.error &&
    result.text.includes('denied by a built-in Claude Code safety check')
  )
    return {status: 'expired', decision: 'deny'};
  if (
    result.error &&
    result.text.startsWith(
      "The user doesn't want to proceed with this tool use",
    )
  )
    return {status: 'answered', decision: 'deny', answeredBy: 'terminal'};

  const text = result.text.trim();
  const appliedDeny =
    offered?.decision === 'deny' &&
    result.error &&
    [text, text.replace(/^Permission denied for \S+: +/, '')].includes(
      offered.reason,
    );
  if (offered?.decision === 'allow' || appliedDeny)
    return {
      status: 'answered',
      decision: offered?.decision,
      answeredBy: offered?.by,
    };
  if (!result.error)
    return {status: 'answered', decision: 'allow', answeredBy: 'terminal'};
  return {status: 'answered'};
}
