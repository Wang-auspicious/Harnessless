import {useEffect, useState} from 'react';
import {
  BOT_ITEMS_STALE_OPTIONS,
  BOT_NAME_MAX_LENGTH,
  BOT_PERMISSION_MODES,
  DEFAULT_BOT_AVATAR_COLOR,
  type BotAvatarOutfit,
  type BotItemsStaleSetting,
  type BotPermissionMode,
} from '../../../../../shared/bot-system.ts';
import {BOT_TEMPLATE_SKILLS} from '../../../../../shared/bot-templates.ts';
import {
  supportsChiefToolCalling,
  type BotManifest,
} from '../../../../../shared/bot-workspace.ts';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../../main/providers/local-cli-discovery.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar, invalidateUploadedAvatarCache} from './BotAvatar.tsx';
import {
  BotAvatarPicker,
  type BotAvatarPickerValue,
} from './BotAvatarPicker.tsx';
import {botApi} from './botApi.ts';

export function BotSettingsModal({
  language,
  bot,
  installedSkills,
  onSaved,
  onArchived,
  onCancel,
}: {
  readonly language: StudioLang;
  readonly bot: BotManifest;
  readonly installedSkills: readonly string[];
  readonly onSaved: (updated: BotManifest, skills: readonly string[]) => void;
  readonly onArchived: (botId: string) => void;
  readonly onCancel: () => void;
}) {
  const [clis, setClis] = useState<readonly DiscoveredLocalCli[]>([]);
  const [name, setName] = useState(bot.name);
  const [primaryCli, setPrimaryCli] = useState<LocalCliId>(bot.primaryCli);
  const [fallbackCli, setFallbackCli] = useState<LocalCliId | null>(
    bot.fallbackCli,
  );
  const [model, setModel] = useState(bot.model);
  const [maxConcurrency, setMaxConcurrency] = useState(bot.maxConcurrency);
  const [status, setStatus] = useState<'enabled' | 'paused'>(bot.status);
  const [purpose, setPurpose] = useState(bot.purpose ?? '');
  const [watches, setWatches] = useState(bot.watches ?? '');
  const [does, setDoes] = useState(bot.does ?? '');
  const [reports, setReports] = useState(bot.reports ?? '');
  const [permissionMode, setPermissionMode] = useState<BotPermissionMode>(
    bot.permissionMode ?? 'standard',
  );
  const [lookEnabled, setLookEnabled] = useState(
    bot.lookAround?.enabled ?? false,
  );
  const [lookMinutes, setLookMinutes] = useState(
    bot.lookAround?.everyMinutes ?? 60,
  );
  const [tidyEnabled, setTidyEnabled] = useState(bot.tidyUp?.enabled ?? true);
  const [tidyMinutes, setTidyMinutes] = useState(
    bot.tidyUp?.everyMinutes ?? 1440,
  );
  const [itemsStaleDays, setItemsStaleDays] = useState<BotItemsStaleSetting>(
    bot.itemsStaleDays ?? 7,
  );
  const [skills, setSkills] = useState<string[]>([...installedSkills]);

  const [avatarVal, setAvatarVal] = useState<BotAvatarPickerValue>({
    avatar: bot.avatar ?? 'mascot:A1',
    avatarColor: bot.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR,
    avatarOutfit: (bot.avatarOutfit as BotAvatarOutfit | null) ?? null,
  });
  const [showAvatarEditor, setShowAvatarEditor] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void botApi.detectClis().then(({clis: detected}) => {
      if (!alive) return;
      const eligible = detected.filter(
        c =>
          c.available &&
          c.authReady &&
          (bot.kind !== 'chief' || supportsChiefToolCalling(c.id)),
      );
      setClis(eligible);
    });
    return () => {
      alive = false;
    };
  }, [bot.kind]);

  const currentCliInfo = clis.find(c => c.id === primaryCli);
  const availableModels =
    currentCliInfo?.models.filter(
      m => m.authReady !== false && m.reachable !== false,
    ) ?? [];

  const handleSave = async () => {
    setBusy(true);
    setError('');
    try {
      const cliEntry = clis.find(c => c.id === primaryCli);
      let updated = (
        await botApi.updateBot(bot.id, {
          name: name.trim() || bot.name,
          ...(primaryCli !== bot.primaryCli ||
          model !== bot.model ||
          fallbackCli !== bot.fallbackCli
            ? {primaryCli, fallbackCli, model}
            : {}),
          vendorBrand:
            cliEntry?.models[0]?.provider ?? cliEntry?.id ?? bot.vendorBrand,
          maxConcurrency,
          status,
          purpose: purpose.trim(),
          watches: watches.trim(),
          does: does.trim(),
          reports: reports.trim(),
          permissionMode,
          lookAround: {enabled: lookEnabled, everyMinutes: lookMinutes},
          tidyUp: {enabled: tidyEnabled, everyMinutes: tidyMinutes},
          itemsStaleDays,
          skillIds: skills,
          ...(avatarVal.pendingUploadPngBase64
            ? {}
            : {
                avatar: avatarVal.avatar,
                avatarColor: avatarVal.avatarColor,
                avatarOutfit: avatarVal.avatarOutfit,
              }),
        })
      ).bot;

      if (avatarVal.pendingUploadPngBase64) {
        const up = await botApi.uploadAvatar(bot.id, {
          pngBase64: avatarVal.pendingUploadPngBase64,
          avatarColor: avatarVal.avatarColor,
          expectedRevision: updated.avatarRevision ?? 0,
          expectedEpoch: updated.avatarRevisionEpoch ?? null,
        });
        updated = up.bot;
        invalidateUploadedAvatarCache(bot.id);
      }

      // Sync skills on disk cleanly
      const added = skills.filter(s => !installedSkills.includes(s));
      const removed = installedSkills.filter(s => !skills.includes(s));
      for (const s of added) {
        await botApi.saveSkill(bot.id, s);
      }
      for (const s of removed) {
        await botApi.removeSkill(bot.id, s);
      }

      onSaved(updated, skills);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevertAvatar = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await botApi.revertAvatar(bot.id);
      invalidateUploadedAvatarCache(bot.id);
      setAvatarVal({
        avatar: res.bot.avatar ?? 'mascot:A1',
        avatarColor: res.bot.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR,
        avatarOutfit: res.bot.avatarOutfit ?? null,
        pendingUploadDataUrl: res.dataUrl ?? null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bot-modal-backdrop" role="dialog" aria-modal="true">
      <div className="bot-modal bot-settings-dialog">
        <header className="bot-modal-header">
          <div className="bot-settings-hero">
            <button
              type="button"
              className="bot-new-avatar-btn"
              onClick={() => setShowAvatarEditor(v => !v)}
              title={t(
                language,
                '编辑头像与配色',
                'Customize avatar & styling',
              )}
            >
              <BotAvatar
                bot={bot}
                avatar={avatarVal.avatar}
                avatarColor={avatarVal.avatarColor}
                avatarOutfit={avatarVal.avatarOutfit}
                previewUploadUrl={avatarVal.pendingUploadDataUrl}
                name={name}
                size={48}
              />
              <span className="bot-new-avatar-edit-pill">✎</span>
            </button>
            <div>
              <h3>
                {t(language, `配置 ${bot.name}`, `Configure ${bot.name}`)}
              </h3>
              <span className="bot-muted-sub">
                {bot.id} · {bot.kind} · SOUL rev{' '}
                <code>{(bot.soulRevision ?? '').slice(0, 8) || 'init'}</code>
              </span>
            </div>
          </div>
          <button
            type="button"
            className="bot-icon-btn"
            onClick={onCancel}
            aria-label={t(language, '关闭', 'Close')}
          >
            ✕
          </button>
        </header>

        <div className="bot-settings-scroll">
          {showAvatarEditor && (
            <section className="bot-settings-card">
              <div className="bot-settings-card-head">
                <strong>
                  {t(language, '视觉形象与装扮', 'Avatar & Appearance')}
                </strong>
                <button
                  type="button"
                  className="bot-chip-btn"
                  disabled={busy}
                  onClick={() => void handleRevertAvatar()}
                >
                  {t(language, '恢复上一版本', 'Revert / Reset')}
                </button>
              </div>
              <BotAvatarPicker
                language={language}
                value={avatarVal}
                botName={name}
                onChange={setAvatarVal}
              />
            </section>
          )}

          {/* First select inside .bot-modal MUST remain Primary CLI for automated harness assertions */}
          <section className="bot-settings-card">
            <div className="bot-settings-card-head">
              <strong>
                {t(language, '运行代理与模型', 'Agent Engine & Concurrency')}
              </strong>
              <span className="bot-mini-pill">
                {status === 'paused'
                  ? t(language, '已暂停', 'Paused')
                  : t(language, '运行中', 'Active')}
              </span>
            </div>

            <div className="bot-form-two-col">
              <label className="bot-field-label">
                <span>{t(language, '主运行 CLI', 'Primary CLI')}</span>
                <select
                  value={primaryCli}
                  onChange={e => {
                    const next = e.target.value as LocalCliId;
                    setPrimaryCli(next);
                    setModel('');
                    if (fallbackCli === next) setFallbackCli(null);
                  }}
                >
                  {!currentCliInfo && (
                    <option value={primaryCli} disabled>
                      {primaryCli} ({t(language, '不可用', 'unavailable')})
                    </option>
                  )}
                  {clis.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.label} ({c.id})
                    </option>
                  ))}
                </select>
              </label>

              <label className="bot-field-label">
                <span>{t(language, '模型 Model', 'Model')}</span>
                <select
                  value={model}
                  onChange={e => setModel(e.target.value)}
                  disabled={!currentCliInfo}
                >
                  <option value="">
                    {t(language, 'CLI 默认', 'CLI default')}
                  </option>
                  {model && !availableModels.some(m => m.id === model) && (
                    <option value={model} disabled>
                      {model}
                    </option>
                  )}
                  {availableModels.map(m => (
                    <option key={m.id} value={m.id}>
                      {m.label || m.id}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="bot-form-two-col">
              <label className="bot-field-label">
                <span>{t(language, '备用 CLI', 'Fallback CLI')}</span>
                <select
                  value={fallbackCli ?? ''}
                  onChange={e =>
                    setFallbackCli(
                      (e.target.value || null) as LocalCliId | null,
                    )
                  }
                >
                  <option value="">{t(language, '无', 'None')}</option>
                  {clis
                    .filter(c => c.id !== primaryCli)
                    .map(c => (
                      <option key={c.id} value={c.id}>
                        {c.label} ({c.id})
                      </option>
                    ))}
                </select>
              </label>

              <label className="bot-field-label">
                <span>{t(language, '最大并行度', 'Max Concurrency')}</span>
                <select
                  value={String(maxConcurrency)}
                  onChange={e => setMaxConcurrency(Number(e.target.value))}
                >
                  {[1, 2, 3, 4].map(n => (
                    <option key={n} value={String(n)}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </section>

          <section className="bot-settings-card">
            <div className="bot-settings-card-head">
              <strong>
                {t(language, '身份与分工设置', 'Profile & Role Summary')}
              </strong>
              <label className="bot-inline-switch">
                <input
                  type="checkbox"
                  checked={status === 'enabled'}
                  onChange={e =>
                    setStatus(e.target.checked ? 'enabled' : 'paused')
                  }
                />
                <span>{t(language, '启用该 Bot', 'Bot Enabled')}</span>
              </label>
            </div>

            <label className="bot-field-label">
              <span>{t(language, '名称', 'Display Name')}</span>
              <input
                type="text"
                maxLength={BOT_NAME_MAX_LENGTH}
                value={name}
                onChange={e => setName(e.target.value)}
              />
            </label>

            <label className="bot-field-label">
              <span>{t(language, '使命描述', 'Mission')}</span>
              <input
                type="text"
                value={purpose}
                onChange={e => setPurpose(e.target.value)}
              />
            </label>

            <div className="bot-duties-editor">
              <label className="bot-field-label">
                <span>{t(language, '盯防 (Watches)', 'Watches')}</span>
                <input
                  type="text"
                  value={watches}
                  onChange={e => setWatches(e.target.value)}
                />
              </label>
              <label className="bot-field-label">
                <span>{t(language, '动作 (Does)', 'Does')}</span>
                <input
                  type="text"
                  value={does}
                  onChange={e => setDoes(e.target.value)}
                />
              </label>
              <label className="bot-field-label">
                <span>{t(language, '汇报 (Reports)', 'Reports')}</span>
                <input
                  type="text"
                  value={reports}
                  onChange={e => setReports(e.target.value)}
                />
              </label>
            </div>
          </section>

          <section className="bot-settings-card">
            <div className="bot-settings-card-head">
              <strong>
                {t(
                  language,
                  '权限模式（运行时强制）',
                  'Permissions (Enforced by Runtime)',
                )}
              </strong>
            </div>
            <p className="bot-muted-sub">
              {t(
                language,
                '修改 SOUL.md 或 MEMORY.md 无法绕过此运行时能力边界。',
                'Editing SOUL.md or MEMORY.md cannot escalate capabilities beyond this boundary.',
              )}
            </p>
            <div className="bot-perm-pills">
              {BOT_PERMISSION_MODES.map(mode => (
                <button
                  key={mode}
                  type="button"
                  className={`bot-chip-btn ${permissionMode === mode ? 'is-active' : ''}`}
                  onClick={() => setPermissionMode(mode)}
                >
                  {mode}
                </button>
              ))}
            </div>
          </section>

          <section className="bot-settings-card">
            <div className="bot-settings-card-head">
              <strong>
                {t(
                  language,
                  '定时巡检、记忆整理与工单清理',
                  'Schedules & Stale Items',
                )}
              </strong>
            </div>
            <div className="bot-schedule-row">
              <label className="bot-inline-switch">
                <input
                  type="checkbox"
                  checked={lookEnabled}
                  onChange={e => setLookEnabled(e.target.checked)}
                />
                <span>
                  {t(language, '主动巡检 (Look-around)', 'Look-around check')}
                </span>
              </label>
              <input
                type="number"
                min={5}
                max={1440}
                value={lookMinutes}
                disabled={!lookEnabled}
                onChange={e => setLookMinutes(Number(e.target.value) || 30)}
                style={{width: 84}}
              />
              <span className="bot-muted-sub">
                {t(language, '分钟/次', 'min')}
              </span>
            </div>

            <div className="bot-schedule-row">
              <label className="bot-inline-switch">
                <input
                  type="checkbox"
                  checked={tidyEnabled}
                  onChange={e => setTidyEnabled(e.target.checked)}
                />
                <span>
                  {t(language, '记忆整理 (Memory upkeep)', 'Memory upkeep')}
                </span>
              </label>
              <input
                type="number"
                min={60}
                max={10080}
                value={tidyMinutes}
                disabled={!tidyEnabled}
                onChange={e => setTidyMinutes(Number(e.target.value) || 1440)}
                style={{width: 84}}
              />
              <span className="bot-muted-sub">
                {t(language, '分钟/次', 'min')}
              </span>
            </div>

            <div className="bot-schedule-row">
              <span>
                {t(language, '未响应工单标陈旧天数', 'Mark items stale after')}
              </span>
              <select
                value={String(itemsStaleDays)}
                onChange={e => {
                  const raw = e.target.value;
                  setItemsStaleDays(
                    raw === 'never'
                      ? 'never'
                      : (Number(raw) as BotItemsStaleSetting),
                  );
                }}
                style={{width: 120}}
              >
                {BOT_ITEMS_STALE_OPTIONS.map(opt => (
                  <option key={String(opt)} value={String(opt)}>
                    {opt === 'never'
                      ? t(language, '永不', 'Never')
                      : t(language, `${opt} 天`, `${opt} days`)}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section className="bot-settings-card">
            <div className="bot-settings-card-head">
              <strong>
                {t(language, '挂载技能 (Skills)', 'Installed Skills')}
              </strong>
              <span className="bot-mini-pill">{skills.length}</span>
            </div>
            <div className="bot-skills-toggle-grid">
              {BOT_TEMPLATE_SKILLS.map(sk => {
                const active = skills.includes(sk.id);
                return (
                  <button
                    key={sk.id}
                    type="button"
                    className={`bot-chip-btn ${active ? 'is-active' : ''}`}
                    onClick={() =>
                      setSkills(prev =>
                        prev.includes(sk.id)
                          ? prev.filter(x => x !== sk.id)
                          : [...prev, sk.id],
                      )
                    }
                  >
                    {t(language, sk.labelZh, sk.labelEn)}
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {error && <p className="bot-inline-error">{error}</p>}

        <footer className="bot-modal-actions">
          {bot.kind !== 'chief' && (
            <button
              type="button"
              className="bot-btn-danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await botApi.archiveBot(bot.id);
                  onArchived(bot.id);
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                  setBusy(false);
                }
              }}
            >
              {t(language, '归档 Bot', 'Archive Bot')}
            </button>
          )}
          <div className="bot-footer-right">
            <button
              type="button"
              className="bot-btn-secondary"
              onClick={onCancel}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              {busy
                ? t(language, '保存中…', 'Saving…')
                : t(language, '保存配置', 'Save Settings')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
