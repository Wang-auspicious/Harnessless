import {useState, type ReactElement} from 'react';
import type {PendingApprovalRecord} from '../../../../src/shared/command-types.ts';
import type {
  SlackTraceSourceRef,
  SlackTraceStep,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {AgentBrandIcon} from './AgentAvatar.tsx';
import {BotAvatar} from './bots/BotAvatar.tsx';
import {t, type StudioLang} from './studioLocale.ts';

function ChevronIcon({open}: {readonly open: boolean}): ReactElement {
  return (
    <svg
      className={`sl-chevron ${open ? 'is-open' : ''}`}
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M4.5 2.75L7.75 6L4.5 9.25"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function StepLeadingIcon({
  kind,
  status,
  filledCheck,
}: {
  readonly kind?: SlackTraceStep['kind'];
  readonly status?: SlackTraceStep['status'];
  readonly filledCheck?: boolean;
}): ReactElement {
  if (status === 'failed') return <span aria-label="Failed">×</span>;
  if (status === 'running') {
    return (
      <svg
        className="sl-trace-spinner"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="5.75"
          stroke="currentColor"
          strokeOpacity="0.22"
          strokeWidth="1.6"
        />
        <path
          d="M8 2.25A5.75 5.75 0 0 1 13.75 8"
          stroke="#1D9BD1"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (kind === 'thinking') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M8 2.25a4 4 0 0 0-2.5 7.12c.46.37.75.92.75 1.51v.37h3.5v-.37c0-.59.29-1.14.75-1.51A4 4 0 0 0 8 2.25Z"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path
          d="M6.5 13.25h3"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (kind === 'search') {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M8 2.2l1.15 3.15L12.3 6.5 9.15 7.65 8 10.8 6.85 7.65 3.7 6.5l3.15-1.15L8 2.2Z"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <circle cx="12.2" cy="11.8" r="1" fill="currentColor" />
      </svg>
    );
  }

  if (filledCheck) {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.25" fill="currentColor" />
        <path
          d="M5.4 8.15l1.75 1.75 3.5-3.65"
          stroke="var(--mp-page, #ffffff)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.25" />
      <path
        d="M5.4 8.15l1.7 1.7 3.5-3.6"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface SlackToolTraceProps {
  readonly title: string;
  readonly mode?: 'compact' | 'plan';
  readonly status?: 'running' | 'done';
  readonly steps: readonly SlackTraceStep[];
  readonly defaultOpen?: boolean;
  readonly language?: StudioLang;
  readonly onOpenSource?: (source: SlackTraceSourceRef) => void;
}

/**
 * 1:1 Slack Agent collapsible Thinking / Ran N tools / Vertical Plan Timeline.
 * - Collapsed: crisp inline row (`✓ Ran 2 tools >` or `✓ Created a project plan >`)
 * - Expanded: vertical connector rail with circular bullet nodes, concise step copy,
 *   and Slack-blue clickable `Sources` links.
 */
export function SlackToolTrace({
  title,
  mode = 'compact',
  status = 'done',
  steps,
  defaultOpen = false,
  language = 'zh-CN',
  onOpenSource,
}: SlackToolTraceProps): ReactElement | null {
  const [open, setOpen] = useState(defaultOpen || status === 'running');
  const [collapsedStepIds, setCollapsedStepIds] = useState<
    Readonly<Record<string, boolean>>
  >({});
  const [openSourceStepId, setOpenSourceStepId] = useState<string | null>(null);

  if (steps.length === 0 && !title) return null;

  // Compact direct-rows variant (Image 1: Thinking ⌄ / Searched Codebase ⌄)
  const isInlineThinkingPair =
    mode === 'compact' &&
    steps.length > 0 &&
    steps.length <= 2 &&
    steps.every(s => s.kind === 'thinking' || s.kind === 'search');

  if (isInlineThinkingPair) {
    return (
      <div className="sl-trace-stack" data-testid="sd-slack-trace">
        {steps.map(step => {
          const isStepOpen = Boolean(collapsedStepIds[step.id]);
          return (
            <div key={step.id} className="sl-trace-inline-item">
              <button
                type="button"
                className="sl-trace-trigger"
                data-testid="sd-trace-toggle"
                aria-expanded={isStepOpen}
                onClick={() =>
                  setCollapsedStepIds(prev => ({
                    ...prev,
                    [step.id]: !prev[step.id],
                  }))
                }
              >
                <StepLeadingIcon
                  kind={step.kind}
                  status={step.status ?? status}
                />
                <span className="sl-trace-label">{step.label}</span>
                <ChevronIcon open={isStepOpen} />
              </button>
              {isStepOpen && (step.detail || step.sources?.length) ? (
                <div className="sl-trace-inline-detail">
                  {step.detail ? <p>{step.detail}</p> : null}
                  {step.sources && step.sources.length > 0 ? (
                    <div className="sl-trace-source-pills">
                      {step.sources.map((src, idx) => (
                        <button
                          key={`${step.id}-src-${idx}`}
                          type="button"
                          className="sl-trace-source-link"
                          onClick={() => onOpenSource?.(src)}
                        >
                          {src.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className={`sl-trace-block ${open ? 'is-open' : ''}`}
      data-testid="sd-slack-trace"
    >
      <button
        type="button"
        className="sl-trace-trigger"
        data-testid="sd-trace-toggle"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <StepLeadingIcon
          kind="tool"
          status={status}
          filledCheck={mode === 'plan' && status === 'done'}
        />
        <span className="sl-trace-label">{title}</span>
        <ChevronIcon open={open} />
      </button>

      {open && steps.length > 0 ? (
        <div className="sl-trace-timeline" data-testid="sd-trace-timeline">
          {steps.map(step => {
            const stepExpanded = !collapsedStepIds[step.id];
            const sourcesShown = openSourceStepId === step.id;
            return (
              <div key={step.id} className="sl-trace-step">
                <span className="sl-trace-dot" aria-hidden="true" />
                <div className="sl-trace-step-body">
                  <button
                    type="button"
                    className="sl-trace-step-head"
                    aria-expanded={stepExpanded}
                    onClick={() =>
                      setCollapsedStepIds(prev => ({
                        ...prev,
                        [step.id]: !prev[step.id],
                      }))
                    }
                  >
                    <span>{step.label}</span>
                    <ChevronIcon open={stepExpanded} />
                  </button>
                  {stepExpanded && step.detail ? (
                    <p className="sl-trace-step-detail">{step.detail}</p>
                  ) : null}
                  {stepExpanded && step.sources && step.sources.length > 0 ? (
                    <div className="sl-trace-sources-wrap">
                      <button
                        type="button"
                        className="sl-trace-source-link"
                        onClick={() => {
                          if (step.sources && step.sources.length === 1) {
                            onOpenSource?.(step.sources[0]!);
                          } else {
                            setOpenSourceStepId(prev =>
                              prev === step.id ? null : step.id,
                            );
                          }
                        }}
                      >
                        {t(language, '来源', 'Sources')}
                      </button>
                      {sourcesShown ? (
                        <div className="sl-trace-source-pills">
                          {step.sources.map((src, idx) => (
                            <button
                              key={`${step.id}-s-${idx}`}
                              type="button"
                              className="sl-trace-source-chip"
                              onClick={() => onOpenSource?.(src)}
                            >
                              {src.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export interface SlackPromptSuggestionsProps {
  readonly lead?: string;
  readonly prompts: readonly string[];
  readonly subtleLead?: boolean;
  readonly disabled?: boolean;
  readonly onSelectPrompt: (prompt: string) => void;
}

/**
 * 1:1 Slack Agent stacked outlined prompt buttons ("Try these prompts:" /
 * "What can I help you with today?").
 */
export function SlackPromptSuggestions({
  lead,
  prompts,
  subtleLead = false,
  disabled = false,
  onSelectPrompt,
}: SlackPromptSuggestionsProps): ReactElement | null {
  if (prompts.length === 0) return null;
  return (
    <div className="sl-prompts-block" data-testid="sd-slack-prompts">
      {lead ? (
        <div
          className={
            subtleLead ? 'sl-prompts-lead is-subtle' : 'sl-prompts-lead'
          }
        >
          {lead}
        </div>
      ) : null}
      <div className="sl-prompts-list">
        {prompts.map((prompt, idx) => (
          <button
            key={`sp-${idx}`}
            type="button"
            className="sl-prompt-pill"
            disabled={disabled}
            onClick={() => onSelectPrompt(prompt)}
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}

export interface SlackChannelWelcomeProps {
  readonly channelTitle: string;
  readonly botName?: string;
  readonly botAvatar?: string;
  readonly botAvatarColor?: string;
  readonly botAvatarOutfit?: string;
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onSelectPrompt: (prompt: string) => void;
}

/**
 * Clean workspace empty state anchored to the real top-level Orchestrator Bot
 * (never hardcodes legacy PM AGENT or Claude starburst fallback).
 */
export function SlackChannelWelcome({
  channelTitle,
  botName,
  botAvatar,
  botAvatarColor,
  botAvatarOutfit,
  language,
}: SlackChannelWelcomeProps): ReactElement {
  const displayName = botName || t(language, '工程 Bot', 'Engineering Bot');
  return (
    <article
      className="sd-feed-row sl-welcome-row"
      data-testid="sd-channel-welcome"
    >
      <div className="sd-feed-avatar-col">
        <span className="sl-avatar-frame">
          <BotAvatar
            avatar={botAvatar || 'mascot:A1'}
            avatarColor={botAvatarColor || '#e2e8f0'}
            avatarOutfit={botAvatarOutfit || 'tie'}
            name={displayName}
            size={34}
            rounded="square"
          />
        </span>
      </div>
      <div className="sd-feed-content-col">
        <div className="sd-msg-head">
          <strong className="sd-msg-author">{displayName}</strong>
          <span className="sd-slack-agent-badge">
            {t(language, '调度', 'ORCHESTRATOR')}
          </span>
        </div>
        <div className="sl-welcome-copy">
          {t(
            language,
            `工作区「${channelTitle}」已就绪。直接说明目标，我会按原生 CLI 派发异步独立线程，并在左侧和右侧 Flow 实时呈现执行流。`,
            `Workspace "${channelTitle}" is ready. Describe your goal and I will dispatch asynchronous native CLI threads visible in the sidebar and right Flow.`,
          )}
        </div>
      </div>
    </article>
  );
}

export interface SlackInlineApprovalRowProps {
  readonly approval: PendingApprovalRecord;
  readonly theme: 'light' | 'dark';
  readonly language: StudioLang;
  readonly busy: boolean;
  readonly onResolve?: (
    approvalId: string,
    decision: 'approve' | 'reject',
  ) => Promise<void>;
}

/**
 * 1:1 Slack Agent inline Yes / No approval message row (Image 2).
 * Preserves data-pending-approval-id and data-testid="sd-inline-approval-row"
 * so offscreen jump pill and E2E probes keep working seamlessly.
 */
export function SlackInlineApprovalRow({
  approval,
  theme,
  language,
  busy,
  onResolve,
}: SlackInlineApprovalRowProps): ReactElement {
  return (
    <article
      className="sd-feed-row sl-approval-feed-row"
      data-pending-approval-id={approval.approvalId}
      data-testid="sd-inline-approval-row"
    >
      <div className="sd-feed-avatar-col">
        <span className="sl-avatar-frame">
          <AgentBrandIcon kernelId="master" theme={theme} size={36} framed />
        </span>
      </div>
      <div className="sd-feed-content-col">
        <div className="sd-msg-head">
          <strong className="sd-msg-author">
            {t(language, '总控协调官', 'Studio Scout')}
          </strong>
          <span className="sd-slack-agent-badge">AGENT</span>
          <span className="sd-msg-time">
            {approval.commandId} · rev {approval.expectedRevision} ·{' '}
            {approval.riskTier}
          </span>
        </div>
        <p className="sl-approval-copy">{approval.summary}</p>
        <div className="sl-action-btn-row">
          <button
            type="button"
            className="sl-outline-btn"
            disabled={busy || !onResolve}
            onClick={() => void onResolve?.(approval.approvalId, 'approve')}
          >
            {t(language, '同意执行', 'Yes')}
          </button>
          <button
            type="button"
            className="sl-outline-btn"
            disabled={busy || !onResolve}
            onClick={() => void onResolve?.(approval.approvalId, 'reject')}
          >
            {t(language, '拒绝', 'No')}
          </button>
        </div>
      </div>
    </article>
  );
}

export function resolveSourceTab(source: SlackTraceSourceRef): WorkspaceTabId {
  if (source.targetTab) return source.targetTab;
  if (source.blockId) return 'doc';
  return 'doc';
}
