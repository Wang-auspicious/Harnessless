import {useState, type ReactElement, type ReactNode} from 'react';
import {CdsIcon} from './CdsIcon.tsx';
import {t, type StudioLang} from './studioLocale.ts';

/* -------------------- Rich Dark Tooltip (Image 9, 1:1) ------------------ */

export interface ClaudeTooltipProps {
  readonly title: string;
  readonly detail?: string;
  readonly align?: 'center' | 'start' | 'end';
  readonly children: ReactNode;
}

export function ClaudeTooltip({
  title,
  detail,
  align = 'center',
  children,
}: ClaudeTooltipProps): ReactElement {
  return (
    <span className="cds-tip-wrap">
      {children}
      <span
        className={`cds-tip-popup ${detail ? 'is-multiline' : 'is-single'} align-${align}`}
        role="tooltip"
      >
        <span className="cds-tip-title">{title}</span>
        {detail ? <span className="cds-tip-detail">{detail}</span> : null}
      </span>
    </span>
  );
}

/* ------------------ Output Style Definitions (Image 8) ------------------ */

export type OutputStyleId =
  'default' | 'proactive' | 'concise' | 'explanatory' | 'learning' | string;

export interface OutputStylePreset {
  readonly id: OutputStyleId;
  readonly name: string;
  readonly nameZh: string;
  readonly description: string;
  readonly descriptionZh: string;
  readonly promptDirective: string;
  readonly custom?: boolean;
}

export const BUILTIN_OUTPUT_STYLES: readonly OutputStylePreset[] = [
  {
    id: 'default',
    name: 'Default',
    nameZh: '默认 (Default)',
    description: 'Standard engineering assistant tone and structure.',
    descriptionZh: '标准工程总管表达与结构。',
    promptDirective: '',
  },
  {
    id: 'proactive',
    name: 'Proactive',
    nameZh: '主动推进 (Proactive)',
    description:
      'Anticipate follow-ups, flag adjacent risks, and propose concrete next steps.',
    descriptionZh: '主动预判后续风险、暴露关联问题并给出下一步动作。',
    promptDirective:
      'Output style: Proactive. Anticipate follow-ups, surface adjacent risks, and propose concrete next steps.',
  },
  {
    id: 'concise',
    name: 'Concise',
    nameZh: '精简直给 (Concise)',
    description: 'Short, direct answers first with minimal preamble.',
    descriptionZh: '结论先行，短句直给，去除冗余铺垫。',
    promptDirective:
      'Output style: Concise. Lead with the direct answer, keep explanations brief, and avoid filler.',
  },
  {
    id: 'explanatory',
    name: 'Explanatory',
    nameZh: '详尽解析 (Explanatory)',
    description:
      'Explain architectural trade-offs, design rationale, and implementation insights.',
    descriptionZh: '结合变更讲透架构权衡、设计原因与实现洞见。',
    promptDirective:
      'Output style: Explanatory. Explain architectural trade-offs, design rationale, and key insights alongside changes.',
  },
  {
    id: 'learning',
    name: 'Learning',
    nameZh: '教学引导 (Learning)',
    description:
      'Collaborative coaching mode with guided checkpoints and mental models.',
    descriptionZh: '协作教学模式，附带关键概念拆解与检查点。',
    promptDirective:
      'Output style: Learning. Act as a collaborative mentor, build mental models, and include short verification checkpoints.',
  },
];

export const CUSTOM_STYLES_STORAGE_KEY = 'mp:outputStyles:custom:v1';
export const ACTIVE_STYLE_STORAGE_KEY = 'mp:outputStyles:active:v1';

export function loadCustomOutputStyles(): OutputStylePreset[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_STYLES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is OutputStylePreset =>
        Boolean(x) &&
        typeof x === 'object' &&
        typeof (x as OutputStylePreset).id === 'string' &&
        typeof (x as OutputStylePreset).name === 'string',
    );
  } catch {
    return [];
  }
}

export function saveCustomOutputStyle(
  style: OutputStylePreset,
): OutputStylePreset[] {
  const existing = loadCustomOutputStyles().filter(s => s.id !== style.id);
  const next = [...existing, {...style, custom: true}];
  try {
    window.localStorage.setItem(
      CUSTOM_STYLES_STORAGE_KEY,
      JSON.stringify(next),
    );
  } catch {
    // ignore storage errors
  }
  return next;
}

/* ----------- Exact 2-Layer PaneSplit 20x20 SVG (Image 10, 1:1) ---------- */

export function PaneSplitIcon({
  size = 16,
}: {
  readonly size?: number;
}): ReactElement {
  return (
    <svg
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M14.175 4.625L5.825 4.625C4.704 4.625 4.144 4.625 3.717 4.842C3.34 5.034 3.034 5.34 2.842 5.717C2.625 6.144 2.625 6.704 2.625 7.825L2.625 13.175C2.625 14.295 2.625 14.855 2.842 15.283C3.034 15.659 3.34 15.965 3.717 16.157C4.144 16.375 4.704 16.375 5.825 16.375L14.175 16.375C15.295 16.375 15.855 16.375 16.283 16.157C16.659 15.965 16.965 15.659 17.157 15.283C17.375 14.855 17.375 14.295 17.375 13.175L17.375 7.825C17.375 6.704 17.375 6.144 17.157 5.717C16.965 5.34 16.659 5.034 16.283 4.842C15.855 4.625 15.295 4.625 14.175 4.625Z"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M10.75 7.95L10.75 13.05C10.75 13.47 10.75 13.68 10.831 13.84C10.903 13.981 11.018 14.096 11.159 14.168C11.319 14.25 11.53 14.25 11.95 14.25L14.05 14.25C14.47 14.25 14.68 14.25 14.84 14.168C14.981 14.096 15.096 13.981 15.168 13.84C15.25 13.68 15.25 13.47 15.25 13.05L15.25 7.95C15.25 7.529 15.25 7.319 15.168 7.159C15.096 7.018 14.981 6.903 14.84 6.831C14.68 6.75 14.47 6.75 14.05 6.75L11.95 6.75C11.53 6.75 11.319 6.75 11.159 6.831C11.018 6.903 10.903 7.018 10.831 7.159C10.75 7.319 10.75 7.529 10.75 7.95Z"
        fill="currentColor"
      />
      <path
        d="M4.75 7.95L4.75 13.05C4.75 13.47 4.75 13.68 4.831 13.84C4.903 13.981 5.018 14.096 5.159 14.168C5.319 14.25 5.529 14.25 5.95 14.25L8.05 14.25C8.47 14.25 8.68 14.25 8.84 14.168C8.981 14.096 9.096 13.981 9.168 13.84C9.25 13.68 9.25 13.47 9.25 13.05L9.25 7.95C9.25 7.529 9.25 7.319 9.168 7.159C9.096 7.018 8.981 6.903 8.84 6.831C8.68 6.75 8.47 6.75 8.05 6.75L5.95 6.75C5.529 6.75 5.319 6.75 5.159 6.831C5.018 6.903 4.903 7.018 4.831 7.159C4.75 7.319 4.75 7.529 4.75 7.95Z"
        fill="currentColor"
        opacity="0.5"
      />
    </svg>
  );
}

/* ------------- Right-Pane Arrange Popover (Image 10, 1:1) --------------- */

export type PaneDockPosition = 'left' | 'right' | 'top' | 'bottom';

export function ClaudePaneArrangeMenu({
  dock = 'right',
  expanded = false,
  language = 'zh-CN',
  onDockChange,
  onToggleExpand,
  onOpenNewWindow,
}: {
  readonly dock?: PaneDockPosition;
  readonly expanded?: boolean;
  readonly language?: StudioLang;
  readonly onDockChange?: (pos: PaneDockPosition) => void;
  readonly onToggleExpand?: (next: boolean) => void;
  readonly onOpenNewWindow?: () => void;
}): ReactElement {
  const [open, setOpen] = useState(false);

  return (
    <div
      className="cds-arrange-wrap"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className={`mp-toolbar-button ${open ? 'is-on' : ''}`}
        data-testid="pane-arrange-trigger"
        aria-label={t(language, '调整面板布局', 'Arrange pane')}
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <CdsIcon name={expanded ? 'Collapse' : 'Expand'} size="small" />
      </button>

      {open ? (
        <div
          className="cds-arrange-popover"
          data-testid="pane-arrange-popover"
          role="menu"
        >
          <div className="cds-arrange-section">
            <span className="cds-arrange-label">
              {t(language, '移动', 'Move')}
            </span>
            <div className="cds-arrange-row">
              {(
                [
                  {
                    id: 'left',
                    icon: 'PaneLeft',
                    tip: t(language, '停靠左侧', 'Move to left'),
                  },
                  {
                    id: 'right',
                    icon: 'PaneRight',
                    tip: t(language, '停靠右侧', 'Move to right'),
                  },
                  {
                    id: 'top',
                    icon: 'PaneTop',
                    tip: t(language, '停靠顶部', 'Move to top'),
                  },
                  {
                    id: 'bottom',
                    icon: 'PaneBottom',
                    tip: t(language, '停靠底部', 'Move to bottom'),
                  },
                ] as const
              ).map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`pane-dock-${opt.id}`}
                  className={`cds-arrange-icon-btn ${dock === opt.id ? 'is-active' : ''}`}
                  title={opt.tip}
                  aria-label={opt.tip}
                  onClick={() => {
                    onDockChange?.(opt.id);
                    setOpen(false);
                  }}
                >
                  <CdsIcon name={opt.icon} size="small" />
                </button>
              ))}
            </div>
          </div>

          <div className="cds-arrange-section">
            <span className="cds-arrange-label">
              {t(language, '铺满与分屏', 'Fill and arrange')}
            </span>
            <div className="cds-arrange-row">
              <button
                type="button"
                className={`cds-arrange-icon-btn ${expanded ? 'is-active' : ''}`}
                title={t(language, '铺满视图', 'Fill')}
                aria-label={t(language, '铺满视图', 'Fill')}
                onClick={() => {
                  onToggleExpand?.(true);
                  setOpen(false);
                }}
              >
                <CdsIcon name="PaneFill" size="small" />
              </button>
              <button
                type="button"
                className={`cds-arrange-icon-btn ${!expanded ? 'is-active' : ''}`}
                title={t(language, '左右分屏', 'Tile')}
                aria-label={t(language, '左右分屏', 'Tile')}
                onClick={() => {
                  onToggleExpand?.(false);
                  setOpen(false);
                }}
              >
                <PaneSplitIcon size={16} />
              </button>
            </div>
          </div>

          <hr className="cds-arrange-sep" />

          <button
            type="button"
            className="cds-arrange-full-btn"
            onClick={() => {
              onOpenNewWindow?.();
              setOpen(false);
            }}
          >
            <CdsIcon name="WindowNew" size="small" />
            <span>{t(language, '在新窗口中打开', 'Open in new window')}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
