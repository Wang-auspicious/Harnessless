import type {ReactElement} from 'react';
import type {
  ThemeAccent,
  ThemeAppearance,
  ThemeDensity,
  WorkspaceThemePrefs,
} from '../../../../src/shared/workspace-suite-types.ts';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

export interface ThemesModalProps {
  readonly open: boolean;
  readonly prefs: WorkspaceThemePrefs;
  readonly language: StudioLang;
  readonly onChange: (patch: Partial<WorkspaceThemePrefs>) => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
}

/**
 * Restrained neutral & cool accent palette — strictly ZERO terracotta orange (#d97757).
 */
const ACCENTS: readonly {
  readonly id: ThemeAccent;
  readonly label: string;
  readonly swatch: string;
}[] = [
  {id: 'neutral', label: 'Neutral', swatch: '#121211'},
  {id: 'blue', label: 'Blue', swatch: '#2563eb'},
  {id: 'indigo', label: 'Indigo', swatch: '#4338ca'},
  {id: 'teal', label: 'Teal', swatch: '#0f766e'},
  {id: 'emerald', label: 'Emerald', swatch: '#047857'},
  {id: 'slate', label: 'Slate', swatch: '#334155'},
  {id: 'rose', label: 'Rose', swatch: '#be123c'},
];

const APPEARANCES: readonly {
  readonly id: ThemeAppearance;
  readonly zh: string;
  readonly en: string;
}[] = [
  {id: 'light', zh: '浅色 Light', en: 'Light'},
  {id: 'dark', zh: '深色 Dark', en: 'Dark'},
  {id: 'system', zh: '跟随系统', en: 'System'},
];

export function ThemesModal({
  open,
  prefs,
  language,
  onChange,
  onReset,
  onClose,
}: ThemesModalProps): ReactElement | null {
  if (!open) return null;

  return (
    <div
      className="suite-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Themes"
      data-testid="themes-modal"
      onClick={onClose}
    >
      <div className="suite-modal-card" onClick={e => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px 10px',
          }}
        >
          <div>
            <strong style={{fontSize: 16}}>
              {t(language, '外观与主题 Themes', 'Themes')}
            </strong>
            <div
              style={{
                fontSize: 12,
                color: 'var(--cds-ink-muted)',
                marginTop: 2,
              }}
            >
              {t(
                language,
                '实时生效并持久化到工作区配置。',
                'Changes apply straight away and persist.',
              )}
            </div>
          </div>
          <button
            type="button"
            className="cds-quiet-action"
            onClick={onClose}
            aria-label="Close themes modal"
          >
            <CdsIcon name="X" size="xs" />
          </button>
        </div>

        <div
          style={{
            padding: '12px 20px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
          }}
        >
          {/* Appearance */}
          <div>
            <div style={{fontSize: 12.5, fontWeight: 600, marginBottom: 8}}>
              {t(language, '外观模式 Appearance', 'Appearance')}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 10,
              }}
            >
              {APPEARANCES.map(ap => {
                const active = prefs.appearance === ap.id;
                return (
                  <button
                    key={ap.id}
                    type="button"
                    data-testid={`theme-appearance-${ap.id}`}
                    onClick={() => onChange({appearance: ap.id})}
                    style={{
                      padding: 8,
                      borderRadius: 10,
                      border: active
                        ? '2px solid var(--cds-accent)'
                        : '1px solid var(--cds-hairline-strong)',
                      background: 'var(--cds-surface-0)',
                      cursor: 'pointer',
                      textAlign: 'center',
                    }}
                  >
                    <div
                      style={{
                        height: 44,
                        borderRadius: 6,
                        marginBottom: 6,
                        border: '1px solid var(--cds-hairline)',
                        background:
                          ap.id === 'light'
                            ? '#ffffff'
                            : ap.id === 'dark'
                              ? '#151515'
                              : 'linear-gradient(90deg, #ffffff 50%, #151515 50%)',
                      }}
                    />
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: active ? 600 : 500,
                        color: 'var(--cds-ink)',
                      }}
                    >
                      {language === 'zh-CN' ? ap.zh : ap.en}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Theme Accent Colour (Zero Terracotta) */}
          <div>
            <div style={{fontSize: 12.5, fontWeight: 600, marginBottom: 8}}>
              {t(language, '强调色 Accent Colour', 'Theme colour')}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(7, 1fr)',
                gap: 8,
              }}
            >
              {ACCENTS.map(ac => {
                const active = prefs.accent === ac.id;
                return (
                  <button
                    key={ac.id}
                    type="button"
                    data-testid={`theme-accent-${ac.id}`}
                    onClick={() => onChange({accent: ac.id})}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 5,
                      border: 0,
                      background: 'transparent',
                      cursor: 'pointer',
                      padding: 2,
                    }}
                  >
                    <span
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 8,
                        background: ac.swatch,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#ffffff',
                        fontSize: 12,
                        boxShadow: active
                          ? '0 0 0 2px var(--cds-surface-1), 0 0 0 4px var(--cds-ink)'
                          : 'none',
                      }}
                    >
                      {active ? '✓' : ''}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        color: 'var(--cds-ink-secondary)',
                      }}
                    >
                      {ac.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Density */}
          <div>
            <div style={{fontSize: 12.5, fontWeight: 600, marginBottom: 8}}>
              {t(language, '界面密度 Density', 'Density')}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, 1fr)',
                gap: 10,
              }}
            >
              {(
                [
                  [
                    'comfortable',
                    t(language, '舒适 Comfortable', 'Comfortable'),
                  ],
                  ['compact', t(language, '紧凑 Compact', 'Compact')],
                ] as readonly [ThemeDensity, string][]
              ).map(([dId, label]) => {
                const active = prefs.density === dId;
                return (
                  <button
                    key={dId}
                    type="button"
                    data-testid={`theme-density-${dId}`}
                    onClick={() => onChange({density: dId})}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: active
                        ? '2px solid var(--cds-accent)'
                        : '1px solid var(--cds-hairline-strong)',
                      background: 'var(--cds-surface-0)',
                      color: 'var(--cds-ink)',
                      fontSize: 12.5,
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 20px',
            borderTop: '1px solid var(--cds-hairline)',
            background: 'var(--cds-surface-0)',
          }}
        >
          <button type="button" className="cds-btn is-sm" onClick={onReset}>
            {t(language, '恢复默认', 'Reset to defaults')}
          </button>
          <button
            type="button"
            className="cds-btn is-sm is-primary"
            onClick={onClose}
          >
            {t(language, '完成', 'Done')}
          </button>
        </div>
      </div>
    </div>
  );
}
