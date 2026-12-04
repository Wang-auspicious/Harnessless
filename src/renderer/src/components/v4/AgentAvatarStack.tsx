import type {ReactElement} from 'react';
import type {BotDelegationSpan} from '../../../../main/orchestration/types.ts';
import {AgentBrandIcon, type AgentBrandId} from './AgentAvatar.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface AgentAvatarStackProps {
  readonly spans: readonly BotDelegationSpan[];
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
}

function formatSpanRange(
  span: BotDelegationSpan,
  language: StudioLang,
): string {
  if (language === 'zh-CN') {
    const range =
      span.startTurn === span.endTurn
        ? `${span.startTurn}轮`
        : `${span.startTurn}-${span.endTurn}轮`;
    return `${range} ${span.agentLabel}`;
  }
  const range =
    span.startTurn === span.endTurn
      ? `Turn ${span.startTurn}`
      : `Turns ${span.startTurn}-${span.endTurn}`;
  return `${range} ${span.agentLabel}`;
}

export function formatDelegationSummary(
  spans: readonly BotDelegationSpan[],
  language: StudioLang,
): string {
  return spans.map(span => formatSpanRange(span, language)).join(' · ');
}

export function AgentAvatarStack({
  spans,
  theme,
  language,
}: AgentAvatarStackProps): ReactElement | null {
  if (spans.length === 0) return null;
  const visible = spans.slice(0, 6);
  const overflow = spans.length - visible.length;
  const fullSummary = formatDelegationSummary(spans, language);

  return (
    <span
      className="bot-delegation-stack"
      data-testid="bot-delegation-avatar-stack"
      aria-label={t(
        language,
        `本批调用：${fullSummary}`,
        `Delegated batch: ${fullSummary}`,
      )}
    >
      <span className="bot-delegation-avatars">
        {visible.map((span, idx) => (
          <span
            key={`${span.providerKey}-${span.startTurn}-${span.endTurn}-${idx}`}
            className="bot-delegation-avatar"
            data-provider={span.providerKey}
            data-turns={`${span.startTurn}-${span.endTurn}`}
            style={{zIndex: visible.length - idx}}
          >
            <AgentBrandIcon
              kernelId={span.providerKey as AgentBrandId}
              theme={theme}
              size={12}
            />
          </span>
        ))}
        {overflow > 0 ? (
          <span className="bot-delegation-overflow" aria-hidden="true">
            +{overflow}
          </span>
        ) : null}
      </span>
      <span className="bot-delegation-tip" role="tooltip">
        <span className="bot-delegation-tip-title">
          {t(language, '本批编排调用', 'Batch delegation')}
        </span>
        <span className="bot-delegation-tip-detail">{fullSummary}</span>
      </span>
    </span>
  );
}
