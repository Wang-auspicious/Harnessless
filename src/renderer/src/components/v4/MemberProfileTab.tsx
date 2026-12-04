import {useMemo, type ReactElement} from 'react';
import type {
  AgentPersonaRecord,
  CollabChannelRecord,
  CollabDocSnapshot,
  CollabPostRecord,
} from '../../api/v4-types.ts';
import {AgentBrandIcon, resolveBrandForAgent} from './AgentAvatar.tsx';
import {CdsIcon} from './CdsIcon.tsx';
import {
  localizeAgentName,
  localizeAgentSystemPrompt,
  localizeChannelTitle,
  localizeResolvedModelLabel,
  t,
  type StudioLang,
} from './studioLocale.ts';

export interface MemberProfileTabProps {
  readonly member: AgentPersonaRecord | null;
  readonly fallbackAuthor?: {
    readonly id: string;
    readonly name: string;
    readonly kind: 'human' | 'agent';
    readonly avatar: string;
    readonly modelLabel: string;
  } | null;
  readonly posts: readonly CollabPostRecord[];
  readonly channels: readonly CollabChannelRecord[];
  readonly collabDoc?: CollabDocSnapshot;
  readonly theme: 'light' | 'dark';
  readonly language?: StudioLang;
  readonly busy: boolean;
  readonly onMention: (handle: string) => void;
  readonly onClonePersona?: (member: AgentPersonaRecord) => Promise<void>;
  readonly onDeleteMember?: (memberId: string) => Promise<void>;
  readonly onOpenSettings: () => void;
  readonly onJumpToPost?: (channelId: string, threadId?: string) => void;
}

export function MemberProfileTab({
  member,
  fallbackAuthor,
  posts,
  channels,
  collabDoc,
  theme,
  language = 'zh-CN',
  busy,
  onMention,
  onClonePersona,
  onDeleteMember,
  onOpenSettings,
  onJumpToPost,
}: MemberProfileTabProps): ReactElement {
  const actorId = member?.id ?? fallbackAuthor?.id ?? 'human';
  const displayName = member
    ? localizeAgentName(member, language)
    : fallbackAuthor?.name || t(language, '研发负责人', 'Engineering Lead');
  const handle =
    member?.handle ??
    (actorId === 'human'
      ? 'lead'
      : actorId.replace(/^agent-/, '').toLowerCase());
  const isHuman =
    member?.roleKey === 'human_teammate' || fallbackAuthor?.kind === 'human';

  const stats = useMemo(() => {
    const cleanHandle = handle.toLowerCase();
    const authored = posts.filter(p => {
      if (p.authorId === actorId) return true;
      if (isHuman && p.authorId === 'human' && actorId === 'human') return true;
      return (
        p.authorName.toLowerCase() === displayName.toLowerCase() ||
        p.authorId.toLowerCase().includes(cleanHandle)
      );
    });
    const topPosts = authored.filter(p => !p.parentPostId);
    const replies = authored.filter(p => Boolean(p.parentPostId));
    const channelIds = new Set(authored.map(p => p.channelId));
    let docComments = 0;
    if (collabDoc) {
      for (const blk of collabDoc.blocks) {
        for (const c of blk.comments) {
          if (
            c.authorName.toLowerCase() === displayName.toLowerCase() ||
            (isHuman && c.authorKind === 'human')
          ) {
            docComments += 1;
          }
        }
      }
    }
    return {
      total: authored.length,
      topPosts: topPosts.length,
      replies: replies.length,
      docComments,
      channelsCount: channelIds.size,
      recentPosts: [...authored].reverse().slice(0, 12),
    };
  }, [posts, collabDoc, actorId, handle, displayName, isHuman]);

  const channelById = useMemo(
    () => new Map(channels.map(c => [c.id, c])),
    [channels],
  );

  const badgeText = isHuman
    ? t(language, '人类协作者', 'Human Teammate')
    : member
      ? localizeResolvedModelLabel(member.resolvedModelLabel, language)
      : fallbackAuthor?.modelLabel || 'Agent';

  const kernelForIcon = isHuman
    ? 'human'
    : member
      ? resolveBrandForAgent({
          avatarKey: member.avatarKey,
          bindingKind: member.bindingKind,
          providerId: member.providerId,
          harnessId: member.harnessId,
        })
      : resolveBrandForAgent({avatarKey: fallbackAuthor?.avatar});

  return (
    <div className="sd-pane" data-testid="v4-member-profile">
      <div className="sd-profile-hero">
        <div className="sd-profile-banner" />
        <div className="sd-profile-identity">
          <div className="sd-profile-avatar-ring">
            <AgentBrandIcon
              kernelId={kernelForIcon}
              theme={theme}
              size={48}
              framed
            />
          </div>
          <div className="sd-profile-titles">
            <div className="sd-profile-name-row">
              <h3>{displayName}</h3>
              <span className="sd-msg-app-badge">
                {isHuman ? 'HUMAN' : 'AGENT'}
              </span>
            </div>
            <p className="sd-profile-handle">
              @{handle} · {badgeText}
            </p>
          </div>
        </div>

        <p className="sd-profile-bio">
          {member
            ? localizeAgentSystemPrompt(member, language)
            : t(
                language,
                '在频道、设计文档与代码审校中协同推进当前需求交付。',
                'Collaborates in channels, Design Docs, and code reviews for the active workflow.',
              )}
        </p>

        <div className="sd-profile-actions">
          <button
            type="button"
            className="sd-btn is-primary"
            onClick={() => onMention(handle)}
          >
            <CdsIcon name="Chat" size="xs" />
            <span>
              {t(language, `在频道 @${handle}`, `@${handle} in feed`)}
            </span>
          </button>

          {member && onClonePersona && !isHuman ? (
            <button
              type="button"
              className="sd-btn"
              disabled={busy}
              data-testid="v4-clone-persona-btn"
              onClick={() => void onClonePersona(member)}
              title={t(
                language,
                '在同一个底层引擎/模型上派生另一个专业角色',
                'Create another persona sharing the same harness or model',
              )}
            >
              <CdsIcon name="Add" size="xs" />
              <span>{t(language, '同驱动新增角色', 'Clone on harness')}</span>
            </button>
          ) : null}

          <button type="button" className="sd-btn" onClick={onOpenSettings}>
            <CdsIcon name="Settings" size="xs" />
            <span>{t(language, '绑定配置', 'Configure')}</span>
          </button>

          {member &&
          onDeleteMember &&
          member.id !== 'agent-coordinator' &&
          (member.roleKey === 'custom' ||
            member.roleKey === 'human_teammate') ? (
            <button
              type="button"
              className="sd-btn"
              disabled={busy}
              onClick={() => void onDeleteMember(member.id)}
            >
              <CdsIcon name="Trash" size="xs" />
              <span>{t(language, '移除', 'Remove')}</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="sd-profile-stats">
        <div className="sd-profile-stat">
          <strong>{stats.topPosts}</strong>
          <span>{t(language, '主帖', 'Posts')}</span>
        </div>
        <div className="sd-profile-stat">
          <strong>{stats.replies}</strong>
          <span>{t(language, '回复', 'Replies')}</span>
        </div>
        <div className="sd-profile-stat">
          <strong>{stats.docComments}</strong>
          <span>{t(language, '文档批注', 'Doc Notes')}</span>
        </div>
        <div className="sd-profile-stat">
          <strong>{stats.channelsCount}</strong>
          <span>{t(language, '活跃频道', 'Channels')}</span>
        </div>
      </div>

      <div className="sd-profile-activity">
        <h4 className="sd-profile-section-title">
          {t(language, '近期动态', 'Recent Activity')}
        </h4>
        {stats.recentPosts.length === 0 ? (
          <p className="mp-inspector-empty">
            {t(
              language,
              '该成员尚未在当前会话发言，可在左侧或时间线 @ 提及发起协作。',
              'No activity in this session yet. Mention them in the timeline to start collaborating.',
            )}
          </p>
        ) : (
          <div className="sd-profile-feed">
            {stats.recentPosts.map(p => {
              const ch = channelById.get(p.channelId);
              const chLabel = ch
                ? `#${localizeChannelTitle(ch.slug, ch.title, language)}`
                : '#feed';
              return (
                <button
                  key={p.id}
                  type="button"
                  className="sd-profile-activity-row"
                  onClick={() =>
                    onJumpToPost?.(p.channelId, p.parentPostId ?? p.id)
                  }
                >
                  <div className="sd-profile-activity-meta">
                    <span>{chLabel}</span>
                    <span>
                      {new Date(p.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="sd-profile-activity-text">
                    {p.content.replace(/\s+/g, ' ').slice(0, 140)}
                    {p.content.length > 140 ? '…' : ''}
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
