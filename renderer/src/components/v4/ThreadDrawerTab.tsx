import {useState, type ReactElement} from 'react';
import type {
  AgentPersonaRecord,
  CollabPostRecord,
  WorkspaceTabId,
} from '../../api/v4-types.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {BotCandidateReview} from './BotCandidateReview.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {MpMarkdown} from './MpMarkdown.tsx';
import {HistoricalQueryAction} from './HistoricalQueryAction.tsx';
import {RichMediaAttachment} from './RichMediaAttachment.tsx';
import {
  resolveSourceTab,
  SlackPromptSuggestions,
  SlackToolTrace,
} from './SlackAgentParts.tsx';
import {localizeAgentName, t, type StudioLang} from './studioLocale.ts';

export interface ThreadDrawerTabProps {
  readonly rootPost: CollabPostRecord | null;
  readonly replies: readonly CollabPostRecord[];
  readonly agents: readonly AgentPersonaRecord[];
  readonly channelTitle?: string;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onReplyThread: (parentPostId: string, text: string) => Promise<void>;
  readonly onToggleResolve: (
    postId: string,
    nextStatus: 'open' | 'resolved',
  ) => Promise<void>;
  readonly onReact: (postId: string, emoji: string) => Promise<void>;
  readonly onRecoverWorkspaceQuery?: (failedId: string) => Promise<void>;
  readonly onOpenTab: (
    tab: WorkspaceTabId,
    extra?: {readonly blockId?: string},
  ) => void;
}

export function ThreadDrawerTab({
  rootPost,
  replies,
  agents,
  channelTitle,
  theme,
  language = 'zh-CN',
  busy,
  onReplyThread,
  onToggleResolve,
  onReact,
  onRecoverWorkspaceQuery,
  onOpenTab,
}: ThreadDrawerTabProps): ReactElement {
  const [replyText, setReplyText] = useState('');

  if (!rootPost) {
    return (
      <div className="sd-pane">
        <p className="mp-inspector-empty">
          {t(
            language,
            '点击中间讨论流中任意消息下的「回复线程」，即可在此进行聚焦子线程推敲。',
            'Select any message thread from the channel stream to collaborate here.',
          )}
        </p>
      </div>
    );
  }

  const swarmAtt = rootPost.attachments.find(a => a.kind === 'swarm_thread');
  const meetingAtt = rootPost.attachments.find(a => a.kind === 'meeting_card');

  const sendReply = (): void => {
    const trimmed = replyText.trim();
    if (!trimmed || busy) return;
    setReplyText('');
    void onReplyThread(rootPost.id, trimmed);
  };

  const renderFlatEntry = (
    entry: CollabPostRecord,
    isRoot: boolean,
  ): ReactElement => {
    const timeStr = new Date(entry.createdAt).toLocaleTimeString(
      language === 'en' ? 'en-US' : 'zh-CN',
      {
        hour: '2-digit',
        minute: '2-digit',
        hour12: language === 'en',
      },
    );
    const visibleReactions = entry.reactions.filter(r => r.count > 0);
    const traceAtts = entry.attachments.filter(a => a.kind === 'tool_trace');
    const promptAtts = entry.attachments.filter(
      a => a.kind === 'prompt_suggestions',
    );
    const bodyAtts = entry.attachments.filter(
      a =>
        a.kind !== 'tool_trace' &&
        a.kind !== 'prompt_suggestions' &&
        a.kind !== 'meeting_card' &&
        a.kind !== 'swarm_thread',
    );
    return (
      <div
        key={entry.id}
        data-testid={`collab-post-${entry.id}`}
        className="sd-feed-row"
        style={{
          paddingInline: 14,
        }}
      >
        <div className="sd-feed-avatar-col">
          <span className="sl-avatar-frame">
            <AgentBrandIcon
              kernelId={
                entry.authorKind === 'human'
                  ? 'human'
                  : resolveBrandForAgent({avatarKey: entry.authorAvatar})
              }
              theme={theme}
              size={isRoot ? 36 : 32}
              framed
            />
          </span>
        </div>
        <div className="sd-feed-content-col">
          <div className="sd-msg-head">
            <strong className="sd-msg-author">
              {localizeAgentName(
                {id: entry.authorId, displayName: entry.authorName},
                language,
              )}
            </strong>
            {entry.authorKind === 'agent' ? (
              <span className="sd-slack-agent-badge">AGENT</span>
            ) : null}
            <span className="sd-msg-time">{timeStr}</span>
          </div>

          <HistoricalQueryAction
            post={entry}
            language={language}
            busy={busy}
            onRecover={onRecoverWorkspaceQuery}
          />
          {traceAtts.map(att => (
            <SlackToolTrace
              key={att.id}
              title={att.title}
              mode={att.traceMode ?? 'compact'}
              status={att.traceStatus ?? 'done'}
              steps={att.traceSteps ?? []}
              language={language}
              onOpenSource={src =>
                onOpenTab(resolveSourceTab(src), {blockId: src.blockId})
              }
            />
          ))}

          <MpMarkdown
            text={entry.content}
            onMentionClick={handle => {
              const clean = handle.startsWith('@') ? handle : `@${handle}`;
              setReplyText(prev =>
                prev.includes(clean)
                  ? prev
                  : prev.trim()
                    ? `${prev.trim()} ${clean} `
                    : `${clean} `,
              );
            }}
          />

          {bodyAtts.length > 0 ? (
            <div className="sd-feed-attachments">
              {bodyAtts.map(att => (
                <RichMediaAttachment
                  key={att.id}
                  postId={entry.id}
                  attachment={att}
                  busy={busy}
                  language={language}
                  onOpenTab={onOpenTab}
                />
              ))}
            </div>
          ) : null}

          {promptAtts.map(att => (
            <SlackPromptSuggestions
              key={att.id}
              lead={att.promptLead ?? att.title}
              prompts={att.promptChoices ?? []}
              disabled={busy}
              onSelectPrompt={prompt => {
                setReplyText('');
                void onReplyThread(rootPost.id, prompt);
              }}
            />
          ))}

          <div
            className={`sd-post-actions-bar ${visibleReactions.length === 0 ? 'is-quiet-empty' : ''}`}
          >
            {visibleReactions.map(existing => (
              <button
                key={existing.emoji}
                type="button"
                className={`sd-reaction-chip ${existing.byViewer ? 'is-on' : ''}`}
                onClick={() => void onReact(entry.id, existing.emoji)}
              >
                <span>{existing.emoji}</span>
                <span>{existing.count}</span>
              </button>
            ))}
            <button
              type="button"
              className="sd-reaction-chip"
              title={t(language, '添加表态', 'Add reaction')}
              onClick={() => void onReact(entry.id, '🎉')}
            >
              <span>+</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      className="sd-pane"
      style={{height: '100%', paddingBottom: 12}}
      data-testid="v4-thread-tab"
    >
      <div
        className="sd-pane-head"
        style={{paddingBottom: 8, borderBottom: '1px solid var(--mp-rule)'}}
      >
        <div className="sd-pane-title-group">
          <h3 style={{display: 'flex', alignItems: 'center', gap: 7}}>
            {swarmAtt?.swarmColor ? (
              <span
                className={`sl-morandi-dot is-${swarmAtt.swarmColor}`}
                aria-hidden="true"
              />
            ) : null}
            <span>
              {swarmAtt?.title ||
                meetingAtt?.meetingTitle ||
                meetingAtt?.title ||
                t(language, '讨论线程', 'Thread')}
            </span>
          </h3>
          <p>
            {replies.length} {t(language, '条执行记录', 'turns')}
            {swarmAtt?.swarmFileScope && swarmAtt.swarmFileScope.length > 0
              ? ` · ${swarmAtt.swarmFileScope[0]}`
              : channelTitle
                ? ` · ${channelTitle}`
                : ''}
          </p>
        </div>

        <button
          type="button"
          className={`sd-btn ${rootPost.threadStatus === 'resolved' ? '' : 'is-primary'}`}
          disabled={busy}
          onClick={() =>
            void onToggleResolve(
              rootPost.id,
              rootPost.threadStatus === 'resolved' ? 'open' : 'resolved',
            )
          }
        >
          <CdsIcon name="Check" size="xs" />
          <span>
            {rootPost.threadStatus === 'resolved'
              ? t(language, '重新打开', 'Reopen')
              : t(language, '标记解决', 'Resolve')}
          </span>
        </button>
      </div>

      {/* Scrollable flat Slack thread / meeting replay */}
      <div
        style={{
          flex: '1 1 auto',
          minHeight: 0,
          overflow: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
        data-testid="v4-thread-replay-list"
      >
        {rootPost.authorKind === 'agent' &&
          swarmAtt?.swarmCandidateAvailable &&
          swarmAtt.swarmThreadId && (
            <BotCandidateReview
              key={swarmAtt.swarmThreadId}
              sessionId={rootPost.sessionId}
              threadId={swarmAtt.swarmThreadId}
              language={language}
            />
          )}
        {meetingAtt ? (
          <div className="sd-meeting-replay-banner">
            <div className="sd-meeting-replay-head">
              <strong>{meetingAtt.meetingTitle || meetingAtt.title}</strong>
              {meetingAtt.meetingTime ? (
                <span>
                  {meetingAtt.meetingTime}
                  {meetingAtt.meetingDuration
                    ? ` · ${meetingAtt.meetingDuration}`
                    : ''}
                </span>
              ) : null}
            </div>
            {meetingAtt.summaryPoints && meetingAtt.summaryPoints.length > 0 ? (
              <ul
                className="sd-meeting-summary-list"
                style={{margin: '6px 0 0'}}
              >
                {meetingAtt.summaryPoints.map((pt, idx) => (
                  <li key={idx}>{pt}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {renderFlatEntry(rootPost, true)}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            margin: '4px 8px',
            color: 'var(--mp-text-muted)',
            fontSize: 11.5,
          }}
        >
          <span>
            {replies.length} {t(language, '条回复', 'replies')}
          </span>
          <span style={{flex: 1, height: 1, background: 'var(--mp-rule)'}} />
        </div>

        {replies.map(r => renderFlatEntry(r, false))}
      </div>

      {/* Compact Slack-style Thread Reply Composer */}
      <div
        style={{
          flex: 'none',
          border: '1px solid var(--mp-rule)',
          borderRadius: 10,
          background: 'var(--mp-panel)',
          padding: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div className="sd-toolbar-row">
          {agents.slice(0, 5).map(ag => (
            <button
              key={ag.id}
              type="button"
              className="sd-btn"
              style={{height: 22, fontSize: 11, padding: '0 7px'}}
              onClick={() =>
                setReplyText(prev =>
                  prev.trim()
                    ? `${prev.trim()} @${ag.handle} `
                    : `@${ag.handle} `,
                )
              }
            >
              @{ag.handle}
            </button>
          ))}
        </div>
        <div className="sd-toolbar-row">
          <input
            type="text"
            className="sd-input"
            style={{flex: 1}}
            value={replyText}
            onChange={e => setReplyText(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') sendReply();
            }}
            placeholder={t(
              language,
              '回复线程，可 @pm / @architect / @reviewer…',
              'Reply… (@pm, @architect, @reviewer)',
            )}
          />
          <button
            type="button"
            className="sd-btn is-primary"
            disabled={busy || !replyText.trim()}
            onClick={sendReply}
          >
            <CdsIcon name="ArrowReturn" size="xs" />
            <span>{t(language, '发送', 'Reply')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
