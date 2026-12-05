import {useEffect, useMemo, useState} from 'react';
import {
  BOT_IDENTITY_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  BOT_PERMISSION_MODES,
  DEFAULT_BOT_AVATAR_COLOR,
  type BotAvatarOutfit,
  type BotPermissionMode,
} from '../../../../../shared/bot-system.ts';
import {
  BOT_TEMPLATE_SKILLS,
  type BotTemplateCatalogEntry,
} from '../../../../../shared/bot-templates.ts';
import type {BotManifest} from '../../../../../shared/bot-workspace.ts';
import type {
  DiscoveredLocalCli,
  LocalCliId,
} from '../../../../../main/providers/local-cli-discovery.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';
import {
  BotAvatarPicker,
  type BotAvatarPickerValue,
} from './BotAvatarPicker.tsx';
import {botApi} from './botApi.ts';

const CORE_SPECIALIST_IDS = new Set([
  'pm-analyst',
  'architect-lead',
  'core-builder',
  'independent-critic',
  'qa-visual-verifier',
]);

export function NewBotModal({
  language,
  initialTemplate,
  initialStep = 'template',
  initialPrefill,
  coreTemplates,
  fullTemplates,
  onOpenGallery,
  onDone,
  onCancel,
}: {
  readonly language: StudioLang;
  readonly initialTemplate?: BotTemplateCatalogEntry | null;
  readonly initialStep?: 'template' | 'model';
  readonly initialPrefill?: {
    readonly name?: string;
    readonly purpose?: string;
    readonly reportsTo?: string | null;
  };
  readonly coreTemplates: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly primaryCli: LocalCliId;
    readonly vendorBrand: string;
  }>;
  readonly fullTemplates: readonly BotTemplateCatalogEntry[];
  readonly onOpenGallery: () => void;
  readonly onDone: (bot: BotManifest) => void;
  readonly onCancel: () => void;
}) {
  const fourSpecialists = useMemo(() => {
    const core = coreTemplates.filter(item => CORE_SPECIALIST_IDS.has(item.id));
    if (core.length === 4) return core;
    const fromFull = fullTemplates
      .filter(item => CORE_SPECIALIST_IDS.has(item.id))
      .map(item => ({
        id: item.id,
        name: t(language, item.nameZh, item.nameEn),
        primaryCli: item.primaryCli,
        vendorBrand: item.vendorBrand,
      }));
    return fromFull.length === 4 ? fromFull : coreTemplates.slice(0, 4);
  }, [coreTemplates, fullTemplates, language]);

  const [step, setStep] = useState<'template' | 'model'>(initialStep);
  const [templateId, setTemplateId] = useState<string>(
    initialTemplate?.id ?? fourSpecialists[0]?.id ?? 'core-builder',
  );
  const selectedCatalog = useMemo(
    () =>
      fullTemplates.find(item => item.id === templateId) ??
      initialTemplate ??
      null,
    [fullTemplates, templateId, initialTemplate],
  );

  const [clis, setClis] = useState<readonly DiscoveredLocalCli[]>([]);
  const [cliLoadError, setCliLoadError] = useState('');

  const [name, setName] = useState(
    initialPrefill?.name ??
      (selectedCatalog
        ? t(language, selectedCatalog.nameZh, selectedCatalog.nameEn)
        : ''),
  );
  const [purpose, setPurpose] = useState(
    initialPrefill?.purpose ??
      (selectedCatalog
        ? t(language, selectedCatalog.identityZh, selectedCatalog.identityEn)
        : ''),
  );
  const [watches, setWatches] = useState(
    selectedCatalog
      ? t(language, selectedCatalog.watchesZh, selectedCatalog.watchesEn)
      : '',
  );
  const [does, setDoes] = useState(
    selectedCatalog
      ? t(language, selectedCatalog.doesZh, selectedCatalog.doesEn)
      : '',
  );
  const [reports, setReports] = useState(
    selectedCatalog
      ? t(language, selectedCatalog.reportsZh, selectedCatalog.reportsEn)
      : '',
  );

  const [primaryCli, setPrimaryCli] = useState<LocalCliId>(
    selectedCatalog?.primaryCli ?? 'claude',
  );
  const [fallbackCli, setFallbackCli] = useState<LocalCliId | null>(null);
  const [model, setModel] = useState('');
  const [maxConcurrency, setMaxConcurrency] = useState(1);
  const [permissionMode, setPermissionMode] = useState<BotPermissionMode>(
    selectedCatalog?.defaultPermissionMode ?? 'standard',
  );
  const [skillIds, setSkillIds] = useState<string[]>(
    selectedCatalog ? [...selectedCatalog.starterSkills] : ['code-review'],
  );

  const [avatarVal, setAvatarVal] = useState<BotAvatarPickerValue>({
    avatar: selectedCatalog?.avatar ?? 'mascot:B1',
    avatarColor: selectedCatalog?.avatarColor ?? DEFAULT_BOT_AVATAR_COLOR,
    avatarOutfit:
      (selectedCatalog?.avatarOutfit as BotAvatarOutfit | null) ?? null,
  });
  const [showAvatarPicker, setShowAvatarPicker] = useState(false);
  const [showDuties, setShowDuties] = useState(false);

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Sync defaults when user picks a different template
  const applyTemplateDefaults = (nextId: string) => {
    setTemplateId(nextId);
    const cat = fullTemplates.find(item => item.id === nextId);
    const core = coreTemplates.find(item => item.id === nextId);
    if (cat) {
      if (!initialPrefill?.name) {
        setName(t(language, cat.nameZh, cat.nameEn));
      }
      if (!initialPrefill?.purpose) {
        setPurpose(t(language, cat.identityZh, cat.identityEn));
      }
      setWatches(t(language, cat.watchesZh, cat.watchesEn));
      setDoes(t(language, cat.doesZh, cat.doesEn));
      setReports(t(language, cat.reportsZh, cat.reportsEn));
      setPermissionMode(cat.defaultPermissionMode);
      setSkillIds([...cat.starterSkills]);
      setAvatarVal({
        avatar: cat.avatar,
        avatarColor: cat.avatarColor,
        avatarOutfit: cat.avatarOutfit,
      });
    } else if (core) {
      setName(core.name);
    }
  };

  useEffect(() => {
    let alive = true;
    void botApi
      .detectClis()
      .then(({clis: detected}) => {
        if (!alive) return;
        const ready = detected.filter(c => c.available && c.authReady);
        setClis(ready);
        const preferred =
          ready.find(
            c => c.id === (selectedCatalog?.primaryCli ?? primaryCli),
          ) ?? ready[0];
        if (preferred) {
          setPrimaryCli(preferred.id);
          setModel(preferred.defaultModel || preferred.models[0]?.id || '');
        } else {
          setCliLoadError(
            t(
              language,
              '未检测到可用的已登录本地 CLI，请先完成 CLI 认证。',
              'No authenticated local CLI detected. Configure a local CLI first.',
            ),
          );
        }
      })
      .catch(() => {
        if (!alive) return;
        setCliLoadError(
          t(language, 'CLI 探测失败', 'Failed to detect local CLIs'),
        );
      });
    return () => {
      alive = false;
    };
  }, []);

  const currentCliInfo = clis.find(c => c.id === primaryCli);
  const availableModels =
    currentCliInfo?.models.filter(
      m => m.authReady !== false && m.reachable !== false,
    ) ?? [];

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError(t(language, '请输入 Bot 名称', 'Bot name is required'));
      return;
    }
    if (clis.length === 0) {
      setError(
        cliLoadError ||
          t(language, '无可用已认证 CLI', 'No ready CLI available'),
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      const cliEntry = clis.find(c => c.id === primaryCli) ?? clis[0];
      const vendorBrand =
        cliEntry?.models[0]?.provider ??
        selectedCatalog?.vendorBrand ??
        cliEntry?.id ??
        'claude-code';
      const createdRes = await botApi.createBot({
        templateId,
        name: name.trim(),
        primaryCli: cliEntry?.id ?? primaryCli,
        fallbackCli,
        model: model || cliEntry?.defaultModel || '',
        vendorBrand,
        maxConcurrency,
        status: 'enabled',
        avatar: avatarVal.pendingUploadPngBase64
          ? (selectedCatalog?.avatar ?? 'mascot:A1')
          : avatarVal.avatar,
        avatarColor: avatarVal.avatarColor,
        avatarOutfit: avatarVal.avatarOutfit,
        reportsTo:
          initialPrefill?.reportsTo ??
          selectedCatalog?.reportsTo ??
          'chief-supervisor',
        purpose: purpose.trim(),
        watches: watches.trim(),
        does: does.trim(),
        reports: reports.trim(),
        permissionMode,
        skillIds,
      });

      let finalBot = createdRes.bot;
      if (avatarVal.pendingUploadPngBase64) {
        const up = await botApi.uploadAvatar(finalBot.id, {
          pngBase64: avatarVal.pendingUploadPngBase64,
          avatarColor: avatarVal.avatarColor,
        });
        finalBot = up.bot;
      }
      onDone(finalBot);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bot-modal-backdrop" role="dialog" aria-modal="true">
      <div
        className="bot-modal bot-new-dialog"
        style={{
          ['--new-bot-band' as string]:
            avatarVal.avatarColor || DEFAULT_BOT_AVATAR_COLOR,
        }}
      >
        <div className="bot-new-dialog-band" />

        <div className="bot-new-dialog-body">
          <div className="bot-new-dialog-header">
            <div className="bot-new-avatar-trigger-wrap">
              <button
                type="button"
                className="bot-new-avatar-btn"
                title={t(
                  language,
                  '更换吉祥物/头像与装扮',
                  'Customize avatar & outfit',
                )}
                onClick={() => setShowAvatarPicker(prev => !prev)}
              >
                <BotAvatar
                  avatar={avatarVal.avatar}
                  avatarColor={avatarVal.avatarColor}
                  avatarOutfit={avatarVal.avatarOutfit}
                  previewUploadUrl={avatarVal.pendingUploadDataUrl}
                  name={name || 'Bot'}
                  size={58}
                />
                <span className="bot-new-avatar-edit-pill">✎</span>
              </button>
            </div>
            <div className="bot-new-title-col">
              <h3>
                {step === 'template'
                  ? t(
                      language,
                      '新建专职 Bot (步骤 1/2)',
                      'New Specialist Bot (1/2)',
                    )
                  : t(
                      language,
                      '配置角色与运行引擎 (步骤 2/2)',
                      'Configure Bot & Engine (2/2)',
                    )}
              </h3>
              <p className="bot-muted-sub">
                {selectedCatalog
                  ? t(
                      language,
                      selectedCatalog.taglineZh,
                      selectedCatalog.taglineEn,
                    )
                  : t(
                      language,
                      '从岗位模板起步并绑定独立工作目录。',
                      'Start from a specialist role with its own SOUL.md and threads.',
                    )}
              </p>
            </div>
          </div>

          {showAvatarPicker && (
            <div className="bot-new-picker-popover">
              <BotAvatarPicker
                language={language}
                value={avatarVal}
                botName={name || 'Bot'}
                onChange={setAvatarVal}
              />
            </div>
          )}

          {step === 'template' ? (
            <div className="bot-new-step-content">
              <label className="bot-field-label">
                <span>
                  {t(language, '核心岗位模板', 'Specialist Role Template')}
                </span>
                <select
                  value={
                    fourSpecialists.some(t => t.id === templateId)
                      ? templateId
                      : (fourSpecialists[0]?.id ?? templateId)
                  }
                  onChange={e => applyTemplateDefaults(e.target.value)}
                >
                  {fourSpecialists.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.id})
                    </option>
                  ))}
                </select>
              </label>

              {selectedCatalog && (
                <div className="bot-template-snapshot">
                  <div>
                    <strong>
                      {t(language, '默认 SOUL 定位：', 'Default SOUL: ')}
                    </strong>
                    <span>
                      {t(
                        language,
                        selectedCatalog.descriptionZh,
                        selectedCatalog.descriptionEn,
                      )}
                    </span>
                  </div>
                  <div className="bot-preview-pills">
                    {selectedCatalog.starterSkills.map(sk => (
                      <span key={sk} className="bot-mini-pill">
                        {sk}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="bot-gallery-link-bar">
                <button
                  type="button"
                  className="bot-btn-secondary"
                  onClick={onOpenGallery}
                >
                  {t(
                    language,
                    '浏览全部 15+ 场景模板库…',
                    'Browse full 15+ templates catalog…',
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="bot-new-step-content">
              <label className="bot-field-label">
                <span>{t(language, 'Bot 名称', 'Bot Name')}</span>
                <input
                  type="text"
                  maxLength={BOT_NAME_MAX_LENGTH}
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder={t(
                    language,
                    '例如：前端质量检查官',
                    'e.g. PR Reviewer',
                  )}
                />
              </label>

              <label className="bot-field-label">
                <span>
                  {t(
                    language,
                    '职责简介 (IDENTITY.md · ≤200 字)',
                    'Identity Summary (≤200 chars)',
                  )}
                </span>
                <textarea
                  rows={2}
                  maxLength={BOT_IDENTITY_MAX_LENGTH}
                  value={purpose}
                  onChange={e => setPurpose(e.target.value)}
                  placeholder={t(
                    language,
                    '一句话说明该 Bot 的分工边界与核心目标…',
                    'Concise statement of scope and accountability…',
                  )}
                />
              </label>

              <div className="bot-inline-toggle-row">
                <button
                  type="button"
                  className="bot-link-btn"
                  onClick={() => setShowDuties(prev => !prev)}
                >
                  {showDuties
                    ? t(
                        language,
                        '▾ 收起盯防/动作/汇报三要素',
                        '▾ Hide Watches / Does / Reports',
                      )
                    : t(
                        language,
                        '▸ 细化盯防范围 / 执行动作 / 汇报准则',
                        '▸ Customize Watches / Does / Reports',
                      )}
                </button>
              </div>

              {showDuties && (
                <div className="bot-duties-editor">
                  <label className="bot-field-label">
                    <span>{t(language, '盯防范围 (Watches)', 'Watches')}</span>
                    <input
                      type="text"
                      value={watches}
                      onChange={e => setWatches(e.target.value)}
                    />
                  </label>
                  <label className="bot-field-label">
                    <span>{t(language, '执行动作 (Does)', 'Does')}</span>
                    <input
                      type="text"
                      value={does}
                      onChange={e => setDoes(e.target.value)}
                    />
                  </label>
                  <label className="bot-field-label">
                    <span>{t(language, '汇报形式 (Reports)', 'Reports')}</span>
                    <input
                      type="text"
                      value={reports}
                      onChange={e => setReports(e.target.value)}
                    />
                  </label>
                </div>
              )}

              <div className="bot-form-two-col">
                <label className="bot-field-label">
                  <span>{t(language, '主运行 CLI', 'Primary CLI')}</span>
                  <select
                    value={primaryCli}
                    onChange={e => {
                      const nextCli = e.target.value as LocalCliId;
                      setPrimaryCli(nextCli);
                      const found = clis.find(c => c.id === nextCli);
                      setModel(
                        found?.defaultModel ?? found?.models[0]?.id ?? '',
                      );
                    }}
                  >
                    {clis.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.label} ({c.id})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="bot-field-label">
                  <span>{t(language, '模型 Model', 'Model')}</span>
                  {availableModels.length > 0 ? (
                    <select
                      value={model}
                      onChange={e => setModel(e.target.value)}
                    >
                      {availableModels.map(m => (
                        <option key={m.id} value={m.id}>
                          {m.label || m.id}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={model}
                      onChange={e => setModel(e.target.value)}
                      placeholder="default"
                    />
                  )}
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
                    <option value="">{t(language, '无备用', 'None')}</option>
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
                  <span>
                    {t(language, '最大并行线程数', 'Max Concurrency')}
                  </span>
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

              <div className="bot-field-label">
                <span>
                  {t(
                    language,
                    '运行时权限边界（不可被 SOUL.md 覆盖）',
                    'Runtime Permission Boundary (Enforced Outside Markdown)',
                  )}
                </span>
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
              </div>

              <div className="bot-field-label">
                <span>{t(language, '预置技能', 'Starter Skills')}</span>
                <div className="bot-skills-toggle-grid">
                  {BOT_TEMPLATE_SKILLS.slice(0, 8).map(sk => {
                    const active = skillIds.includes(sk.id);
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        className={`bot-chip-btn ${active ? 'is-active' : ''}`}
                        onClick={() =>
                          setSkillIds(prev =>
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
              </div>
            </div>
          )}

          {(error || cliLoadError) && (
            <p className="bot-inline-error">{error || cliLoadError}</p>
          )}

          <div className="bot-modal-actions">
            <button
              type="button"
              className="bot-btn-secondary"
              onClick={onCancel}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            {step === 'template' ? (
              <button
                type="button"
                className="bot-btn-primary"
                onClick={() => {
                  if (!name.trim()) {
                    applyTemplateDefaults(templateId);
                  }
                  setStep('model');
                }}
              >
                {t(language, '配置模型与 CLI', 'Configure Model & CLI')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="bot-btn-secondary"
                  onClick={() => setStep('template')}
                >
                  {t(language, '上一步', 'Back')}
                </button>
                <button
                  type="button"
                  className="bot-btn-primary"
                  disabled={busy}
                  onClick={() => void handleSubmit()}
                >
                  {busy
                    ? t(language, '创建中…', 'Creating…')
                    : t(language, '创建工作空间', 'Create Workspace')}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
