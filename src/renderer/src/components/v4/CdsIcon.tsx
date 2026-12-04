import {useId, type CSSProperties, type ReactElement} from 'react';
import {
  CDS_ANIMATION_AXES,
  CDS_SIZE_SPECS,
  cdsCodepoint,
  cdsOpticalWeight,
  type CdsIconSize,
} from './cds-icons-data.ts';
import {ClaudeFileIcon} from './ClaudeFileIcon.tsx';

export interface CdsIconProps {
  readonly name: string;
  readonly size?: CdsIconSize;
  readonly strong?: boolean;
  readonly anim?: boolean | string;
  readonly className?: string;
  readonly title?: string;
}

export function CdsIcon({
  name,
  size = 'small',
  strong = false,
  anim = false,
  className,
  title,
}: CdsIconProps): ReactElement {
  const code = cdsCodepoint(name) ?? 0xe018;
  const spec = CDS_SIZE_SPECS[size];
  const stroke =
    strong && spec.strong !== undefined ? spec.strong : spec.regular;
  const wght = cdsOpticalWeight(spec.px, stroke);
  const animAttr =
    typeof anim === 'string'
      ? anim
      : anim
        ? (CDS_ANIMATION_AXES[name] ?? 'ANIM')
        : undefined;
  const glyph = String.fromCodePoint(code);
  const style = {
    '--cds-wght': String(wght),
    '--cds-opsz': String(spec.px),
  } as CSSProperties;

  return (
    <span
      className={className ? `cds-icon ${className}` : 'cds-icon'}
      data-size={size}
      data-weight={strong ? 'strong' : undefined}
      data-cds-anim={animAttr}
      data-glyph={glyph}
      style={style}
      title={title}
      aria-hidden="true"
    />
  );
}

export interface StarburstMarkProps {
  readonly size?: number;
  readonly spinning?: boolean;
  readonly prismatic?: boolean;
  readonly className?: string;
}

/** Starburst emblem with optional prismatic 8-petal hero treatment. */
export function StarburstMark({
  size = 20,
  spinning = false,
  prismatic = false,
  className,
}: StarburstMarkProps): ReactElement {
  const gradientId = `ac-prism-grad-${useId().replace(/:/g, '')}`;
  if (prismatic) {
    return (
      <span
        className={[
          'sd-starburst',
          'is-prismatic',
          spinning ? 'is-spinning' : '',
          className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={{width: size, height: size}}
        aria-hidden="true"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 64 64"
          width={size}
          height={size}
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient
              id={gradientId}
              x1="6"
              y1="6"
              x2="58"
              y2="58"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#ec4899" />
              <stop offset="28%" stopColor="#f97316" />
              <stop offset="56%" stopColor="#8b5cf6" />
              <stop offset="82%" stopColor="#3b82f6" />
              <stop offset="100%" stopColor="#14b8a6" />
            </linearGradient>
          </defs>
          <g
            stroke={`url(#${gradientId})`}
            strokeWidth="5.4"
            strokeLinecap="round"
          >
            <line x1="32" y1="6" x2="32" y2="21" />
            <line x1="32" y1="43" x2="32" y2="58" />
            <line x1="6" y1="32" x2="21" y2="32" />
            <line x1="43" y1="32" x2="58" y2="32" />
            <line x1="13.6" y1="13.6" x2="24.2" y2="24.2" />
            <line x1="39.8" y1="39.8" x2="50.4" y2="50.4" />
            <line x1="50.4" y1="13.6" x2="39.8" y2="24.2" />
            <line x1="24.2" y1="39.8" x2="13.6" y2="50.4" />
          </g>
        </svg>
      </span>
    );
  }
  return (
    <span
      className={[
        'sd-starburst',
        spinning ? 'is-spinning' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{width: size, height: size}}
      aria-hidden="true"
    >
      <svg
        data-cds="Spark"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 100 100"
        width={size}
        height={size}
        fill="currentColor"
        stroke="none"
        aria-hidden="true"
      >
        <path d="m19.6 66.5 19.7-11 .3-1-.3-.5h-1l-3.3-.2-11.2-.3L14 53l-9.5-.5-2.4-.5L0 49l.2-1.5 2-1.3 2.9.2 6.3.5 9.5.6 6.9.4L38 49.1h1.6l.2-.7-.5-.4-.4-.4L29 41l-10.6-7-5.6-4.1-3-2-1.5-2-.6-4.2 2.7-3 3.7.3.9.2 3.7 2.9 8 6.1L37 36l1.5 1.2.6-.4.1-.3-.7-1.1L33 25l-6-10.4-2.7-4.3-.7-2.6c-.3-1-.4-2-.4-3l3-4.2L28 0l4.2.6L33.8 2l2.6 6 4.1 9.3L47 29.9l2 3.8 1 3.4.3 1h.7v-.5l.5-7.2 1-8.7 1-11.2.3-3.2 1.6-3.8 3-2L61 2.6l2 2.9-.3 1.8-1.1 7.7L59 27.1l-1.5 8.2h.9l1-1.1 4.1-5.4 6.9-8.6 3-3.5L77 13l2.3-1.8h4.3l3.1 4.7-1.4 4.9-4.4 5.6-3.7 4.7-5.3 7.1-3.2 5.7.3.4h.7l12-2.6 6.4-1.1 7.6-1.3 3.5 1.6.4 1.6-1.4 3.4-8.2 2-9.6 2-14.3 3.3-.2.1.2.3 6.4.6 2.8.2h6.8l12.6 1 3.3 2 1.9 2.7-.3 2-5.1 2.6-6.8-1.6-16-3.8-5.4-1.3h-.8v.4l4.6 4.5 8.3 7.5L89 80.1l.5 2.4-1.3 2-1.4-.2-9.2-7-3.6-3-8-6.8h-.5v.7l1.8 2.7 9.8 14.7.5 4.5-.7 1.4-2.6 1-2.7-.6-5.8-8-6-9-4.7-8.2-.5.4-2.9 30.2-1.3 1.5-3 1.2-2.5-2-1.4-3 1.4-6.2 1.6-8 1.3-6.4 1.2-7.9.7-2.6v-.2H49L43 72l-9 12.3-7.2 7.6-1.7.7-3-1.5.3-2.8L24 86l10-12.8 6-7.9 4-4.6-.1-.5h-.3L17.2 77.4l-4.7.6-2-2 .2-3 1-1 8-5.5Z" />
      </svg>
    </span>
  );
}

export interface FileTypeIconProps {
  readonly filename: string;
  readonly size?: number;
}

export function FileTypeIcon({
  filename,
  size = 14,
}: FileTypeIconProps): ReactElement {
  return <ClaudeFileIcon path={filename} size={size} />;
}
