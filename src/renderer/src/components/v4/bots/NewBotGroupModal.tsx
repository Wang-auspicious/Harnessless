import {useEffect, useRef, useState, type ReactElement} from 'react';
import type {
  BotGroup,
  BotGroupReplyMode,
  BotSidebarBotSummary,
} from '../../../../../shared/bot-group.ts';
import {createBotGroup} from './botApi.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import './bot-group-room.css';

export function NewBotGroupModal({
  open,
  bots,
  language,
  onClose,
  onCreated,
}: {
  readonly open: boolean;
  readonly bots: readonly BotSidebarBotSummary[];
  readonly language: StudioLang;
  readonly onClose: () => void;
  readonly onCreated: (group: BotGroup) => void;
}): ReactElement | null {
  const [name, setName] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [replyMode, setReplyMode] =
    useState<BotGroupReplyMode>('mentions_only');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState('');
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setName('');
      setSelectedIds(bots.slice(0, 3).map(b => b.botId));
      setReplyMode('mentions_only');
      setErr('');
    } else if (open && selectedIds.length === 0 && bots.length >= 2) {
      setSelectedIds(bots.slice(0, 3).map(b => b.botId));
    }
    wasOpenRef.current = open;
  }, [open, bots, selectedIds.length]);

  if (!open) return null;

  const submit = async () => {
    if (!name.trim() || selectedIds.length < 2 || submitting) return;
    setSubmitting(true);
    setErr('');
    try {
      const res = await createBotGroup({
        name: name.trim(),
        memberBotIds: selectedIds,
        replyMode,
      });
      onCreated(res.group);
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bgr-modal-backdrop" onClick={onClose}>
      <div
        className="bgr-modal"
        data-testid="new-bot-group-modal"
        onClick={e => e.stopPropagation()}
      >
        <h2>{t(language, '新建多 Bot 群聊', 'New Bot Group')}</h2>
        <label className="bgr-field">
          <span>{t(language, '群聊名称', 'Group name')}</span>
          <input
            type="text"
            className="bgr-input"
            data-testid="new-bot-group-name"
            autoFocus
            value={name}
            placeholder={t(
              language,
              '例如：DiskSentry 需求评审室',
              'e.g. Architecture Review Room',
            )}
            onChange={e => setName(e.currentTarget.value)}
          />
        </label>
        <div className="bgr-field">
          <span>
            {t(
              language,
              '选择成员（至少 2 位）',
              'Select members (at least 2)',
            )}
          </span>
          <div className="bgr-member-picker">
            {bots.map(bot => {
              const checked = selectedIds.includes(bot.botId);
              return (
                <label key={bot.botId} className="bgr-member-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={e => {
                      setSelectedIds(prev =>
                        e.currentTarget.checked
                          ? [...prev, bot.botId]
                          : prev.filter(id => id !== bot.botId),
                      );
                    }}
                  />
                  <BotAvatar
                    avatar={bot.avatar}
                    avatarColor={bot.avatarColor}
                    avatarOutfit={bot.avatarOutfit}
                    name={bot.name}
                    size={18}
                    rounded="circle"
                  />
                  <span>{bot.name}</span>
                </label>
              );
            })}
          </div>
        </div>
        <label className="bgr-field">
          <span>{t(language, '触发模式', 'Reply mode')}</span>
          <select
            className="bgr-input"
            value={replyMode}
            onChange={e =>
              setReplyMode(
                e.currentTarget.value === 'all' ? 'all' : 'mentions_only',
              )
            }
          >
            <option value="mentions_only">
              {t(
                language,
                '仅 @ 点名时回复（推荐）',
                '@mentions only (recommended)',
              )}
            </option>
            <option value="all">
              {t(language, '无 @ 时全员回复', 'All members reply')}
            </option>
          </select>
        </label>
        {err ? <div className="bgr-turn-status is-error">{err}</div> : null}
        <div className="bgr-modal-foot">
          <button type="button" className="bgr-btn" onClick={onClose}>
            {t(language, '取消', 'Cancel')}
          </button>
          <button
            type="button"
            className="bgr-btn is-primary"
            data-testid="new-bot-group-submit"
            disabled={!name.trim() || selectedIds.length < 2 || submitting}
            onClick={() => void submit()}
          >
            {t(language, '创建群聊', 'Create')}
          </button>
        </div>
      </div>
    </div>
  );
}
