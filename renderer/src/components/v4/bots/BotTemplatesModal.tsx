import {useMemo, useState} from 'react';
import type {BotTemplateCategory} from '../../../../../src/shared/bot-system.ts';
import {
  BOT_TEMPLATE_CATEGORY_LABELS,
  BOT_TEMPLATE_SKILLS,
  groupBotTemplates,
  type BotTemplateCatalogEntry,
} from '../../../../../src/shared/bot-templates.ts';
import {t, type StudioLang} from '../studioLocale.ts';
import {BotAvatar} from './BotAvatar.tsx';

const CATEGORIES: readonly (BotTemplateCategory | 'all')[] = [
  'all',
  'harnessless',
  'coding',
  'releases',
  'support',
  'planning',
  'ops',
  'personal',
];

export function BotTemplatesModal({
  language,
  templates,
  onSelectTemplate,
  onBlank,
  onClose,
}: {
  readonly language: StudioLang;
  readonly templates: readonly BotTemplateCatalogEntry[];
  readonly onSelectTemplate: (entry: BotTemplateCatalogEntry) => void;
  readonly onBlank: () => void;
  readonly onClose: () => void;
}) {
  const [category, setCategory] = useState<BotTemplateCategory | 'all'>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>('code-reviewer');

  const selectableTemplates = useMemo(
    () => templates.filter(item => item.kind !== 'chief'),
    [templates],
  );

  const grouped = useMemo(
    () => groupBotTemplates(category, query),
    [category, query],
  );

  const filteredGroups = useMemo(
    () =>
      grouped.groups
        .map(g => ({
          ...g,
          items: g.items.filter(item => item.kind !== 'chief'),
        }))
        .filter(g => g.items.length > 0),
    [grouped],
  );

  const activeEntry = useMemo(() => {
    const flat = filteredGroups.flatMap(g => g.items);
    return (
      flat.find(item => item.id === selectedId) ??
      flat[0] ??
      selectableTemplates[0] ??
      null
    );
  }, [filteredGroups, selectedId, selectableTemplates]);

  return (
    <div className="bot-modal-backdrop" role="dialog" aria-modal="true">
      <div className="bot-templates-dialog">
        <header className="bot-templates-header">
          <div>
            <h3>{t(language, '专职 Bot 模板库', 'Bot Templates Catalog')}</h3>
            <p className="bot-muted-sub">
              {t(
                language,
                '按研发场景选用专职角色，自动初始化 SOUL.md、职责边界与技能组合。',
                'Pick a specialist role preconfigured with SOUL.md principles, watches, and starter skills.',
              )}
            </p>
          </div>
          <button
            type="button"
            className="bot-icon-btn"
            aria-label={t(language, '关闭', 'Close')}
            onClick={onClose}
          >
            ✕
          </button>
        </header>

        <div className="bot-templates-toolbar">
          <input
            type="search"
            className="bot-search-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t(
              language,
              '搜索模板名称、职责或关键字…',
              'Search templates, duties, or keywords…',
            )}
          />
          <div className="bot-category-chips">
            {CATEGORIES.map(cat => {
              const label = BOT_TEMPLATE_CATEGORY_LABELS[cat];
              return (
                <button
                  key={cat}
                  type="button"
                  className={`bot-chip-btn ${category === cat ? 'is-active' : ''}`}
                  onClick={() => setCategory(cat)}
                >
                  {t(language, label.zh, label.en)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="bot-templates-columns">
          <div className="bot-templates-list">
            {filteredGroups.map(group => {
              const catLabel = BOT_TEMPLATE_CATEGORY_LABELS[group.category];
              return (
                <div key={group.category} className="bot-template-group">
                  <div className="bot-template-group-heading">
                    {t(language, catLabel.zh, catLabel.en)}
                  </div>
                  {group.items.map(item => {
                    const isSelected = activeEntry?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`bot-template-row ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => setSelectedId(item.id)}
                      >
                        <BotAvatar
                          avatar={item.avatar}
                          avatarColor={item.avatarColor}
                          avatarOutfit={item.avatarOutfit}
                          name={t(language, item.nameZh, item.nameEn)}
                          size={32}
                        />
                        <div className="bot-template-row-body">
                          <div className="bot-template-row-title">
                            <strong>
                              {t(language, item.nameZh, item.nameEn)}
                            </strong>
                            <span className="bot-mini-pill">
                              {item.starterSkills.length}{' '}
                              {t(language, '技能', 'skills')}
                            </span>
                          </div>
                          <p>{t(language, item.taglineZh, item.taglineEn)}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })}
            {filteredGroups.length === 0 && (
              <div className="bot-empty-box">
                {t(
                  language,
                  '未找到匹配模板。',
                  'No matching templates found.',
                )}
              </div>
            )}
          </div>

          <div className="bot-templates-preview">
            {activeEntry ? (
              <>
                <div className="bot-preview-hero">
                  <BotAvatar
                    avatar={activeEntry.avatar}
                    avatarColor={activeEntry.avatarColor}
                    avatarOutfit={activeEntry.avatarOutfit}
                    name={t(language, activeEntry.nameZh, activeEntry.nameEn)}
                    size={56}
                  />
                  <div>
                    <h4>
                      {t(language, activeEntry.nameZh, activeEntry.nameEn)}
                    </h4>
                    <div className="bot-preview-badges">
                      <span className="bot-mini-pill">{activeEntry.kind}</span>
                      <span className="bot-mini-pill">
                        CLI: {activeEntry.primaryCli}
                      </span>
                      <span className="bot-mini-pill">
                        {activeEntry.defaultPermissionMode}
                      </span>
                    </div>
                  </div>
                </div>

                <p className="bot-preview-desc">
                  {t(
                    language,
                    activeEntry.descriptionZh,
                    activeEntry.descriptionEn,
                  )}
                </p>

                <div className="bot-preview-section">
                  <div className="bot-preview-label">
                    {t(language, '职责分工 (IDENTITY.md)', 'Role Contract')}
                  </div>
                  <dl className="bot-duty-grid">
                    <dt>{t(language, '盯防范围', 'Watches')}</dt>
                    <dd>
                      {t(
                        language,
                        activeEntry.watchesZh,
                        activeEntry.watchesEn,
                      )}
                    </dd>
                    <dt>{t(language, '执行动作', 'Does')}</dt>
                    <dd>
                      {t(language, activeEntry.doesZh, activeEntry.doesEn)}
                    </dd>
                    <dt>{t(language, '汇报输出', 'Reports')}</dt>
                    <dd>
                      {t(
                        language,
                        activeEntry.reportsZh,
                        activeEntry.reportsEn,
                      )}
                    </dd>
                  </dl>
                </div>

                <div className="bot-preview-section">
                  <div className="bot-preview-label">
                    {t(language, '运行播报示例', 'Example Output')}
                  </div>
                  <div className="bot-example-bubble">
                    {t(language, activeEntry.exampleZh, activeEntry.exampleEn)}
                  </div>
                </div>

                <div className="bot-preview-section">
                  <div className="bot-preview-label">
                    {t(language, '首次启动动作', 'What it does first')}
                  </div>
                  <p className="bot-preview-first-chat">
                    {t(
                      language,
                      activeEntry.firstChatZh,
                      activeEntry.firstChatEn,
                    )}
                  </p>
                  {activeEntry.needsSetupEn && (
                    <div className="bot-setup-hint">
                      {t(
                        language,
                        activeEntry.needsSetupZh ?? activeEntry.needsSetupEn,
                        activeEntry.needsSetupEn,
                      )}
                    </div>
                  )}
                </div>

                <div className="bot-preview-section">
                  <div className="bot-preview-label">
                    {t(language, '预置技能与巡检节奏', 'Comes with')}
                  </div>
                  <div className="bot-preview-pills">
                    {activeEntry.starterSkills.map(sk => {
                      const spec = BOT_TEMPLATE_SKILLS.find(s => s.id === sk);
                      return (
                        <span key={sk} className="bot-skill-chip">
                          {spec ? t(language, spec.labelZh, spec.labelEn) : sk}
                        </span>
                      );
                    })}
                    {activeEntry.lookAround.enabled && (
                      <span className="bot-skill-chip is-schedule">
                        {t(
                          language,
                          `每 ${activeEntry.lookAround.everyMinutes} 分钟巡检`,
                          `Check every ${activeEntry.lookAround.everyMinutes}m`,
                        )}
                      </span>
                    )}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>

        <footer className="bot-templates-footer">
          <button type="button" className="bot-btn-secondary" onClick={onBlank}>
            {t(language, '从空白创建', 'Blank bot')}
          </button>
          <div className="bot-footer-right">
            <button
              type="button"
              className="bot-btn-secondary"
              onClick={onClose}
            >
              {t(language, '取消', 'Cancel')}
            </button>
            <button
              type="button"
              className="bot-btn-primary"
              disabled={!activeEntry}
              onClick={() => activeEntry && onSelectTemplate(activeEntry)}
            >
              {t(language, '使用此模板…', 'Use template…')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
