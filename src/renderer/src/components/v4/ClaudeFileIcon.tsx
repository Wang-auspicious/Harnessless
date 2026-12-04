import type {CSSProperties, ReactElement} from 'react';
import data from './file-type-icons.json';
import {cdsCodepoint, cdsOpticalWeight} from './cds-icons-data.ts';

type IconNode = readonly [
  tag: string,
  attributes: Readonly<Record<string, string>>,
  children?: readonly IconNode[],
];
interface IconSet {
  defaultIcon: string;
  palette: Readonly<Record<string, readonly [string, string]>>;
  fileNames: Readonly<Record<string, string>>;
  fileExtensions: Readonly<Record<string, string>>;
  icons: Readonly<Record<string, string>>;
}
const icons = data as unknown as IconSet;
const svgBodies = new Map<string, string>();
// These Pierre glyphs have a separate tinted tile underneath the lettermark.
// Other duotone paths (including the Python mark and the folded sheet) are part of the icon.
const tiledIcons = new Set([
  'bash',
  'css',
  'html',
  'javascript',
  'typescript',
  'bootstrap',
  'npm',
  'wasm',
]);
const codeExtensions = new Set(
  'js.jsx.gs.ts.tsx.py.rb.go.rs.c.cpp.h.hpp.java.kt.swift.sh.bash.zsh.json.yaml.yml.toml.xml.html.css.scss.sql.graphql.proto.lua.r.mjs.cjs.mts.cts.pyi.pyw.cs.php.pl.dart.scala.groovy.ex.hs.clj.vue.less.htm.xhtml'.split(
    '.',
  ),
);

function fallbackGlyph(basename: string): string | undefined {
  const ext = basename.includes('.')
    ? basename.slice(basename.lastIndexOf('.') + 1).toLowerCase()
    : '';
  if (basename.includes('SKILL.md') || ext === 'skill' || ext === 'plugin')
    return 'Scroll';
  if (['md', 'markdown'].includes(ext)) return 'Note';
  if (['html', 'htm', 'xhtml'].includes(ext)) return 'Globe';
  if (['ppt', 'pptx'].includes(ext)) return 'Slides';
  if (['jsonl', 'parquet', 'db', 'sqlite', 'sqlite3'].includes(ext))
    return 'Database';
  if (['csv', 'tsv', 'xls', 'xlsx'].includes(ext)) return 'Spreadsheet';
  if (
    [
      'ico',
      'svg',
      'png',
      'jpg',
      'jpeg',
      'gif',
      'bmp',
      'webp',
      'mermaid',
      'mmd',
    ].includes(ext)
  )
    return 'Image';
  if (codeExtensions.has(ext)) return 'Code';
}
function resolveIcon(path: string): {svg: string} | {glyph: string} {
  const basename =
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? '';
  const name = basename.toLowerCase();
  if (Object.hasOwn(icons.fileNames, name))
    return {svg: icons.fileNames[name]!};
  for (
    let dot = name.indexOf('.');
    dot !== -1;
    dot = name.indexOf('.', dot + 1)
  ) {
    const suffix = name.slice(dot + 1);
    if (Object.hasOwn(icons.fileExtensions, suffix))
      return {svg: icons.fileExtensions[suffix]!};
  }
  const glyph = fallbackGlyph(basename);
  return glyph ? {glyph} : {svg: icons.defaultIcon};
}

// Only serialized nodes from Claude's bundled, licensed Pierre collection enter this renderer.
function svgBody(id: string): string {
  const cached = svgBodies.get(id);
  if (cached !== undefined) return cached;
  const escape = (s: string) =>
    s
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  const node = ([tag, attributes, children]: IconNode): string => {
    const attrs = Object.entries(attributes)
      .map(([key, value]) => {
        const pair = value.startsWith('$')
          ? icons.palette[value.slice(1)]
          : undefined;
        const color = pair
          ? `light-dark(${pair[0]}, ${pair[1]})`
          : value.startsWith('$')
            ? 'currentColor'
            : value;
        return ` ${key}="${escape(color)}"`;
      })
      .join('');
    return `<${tag}${attrs}>${children?.map(node).join('') ?? ''}</${tag}>`;
  };
  const body = (
    JSON.parse(icons.icons[id] ?? icons.icons[icons.defaultIcon]!) as IconNode[]
  )
    .filter(
      ([, attrs], index) =>
        !(tiledIcons.has(id) && index === 0 && attrs.opacity === '.2'),
    )
    .map(node)
    .join('');
  svgBodies.set(id, body);
  return body;
}
const sizeOf = (px: number) => (Number.isFinite(px) && px > 0 ? px : 16);
const dimension = (px: number) =>
  `calc(${px / 16}rem * var(--cds-rem-scale, 1))`;

/** Static companion to ClaudeFileIcon for the sanitized Markdown renderer. */
export function claudeFileIconHtml(path: string, size = 16): string {
  const px = sizeOf(size),
    dim = dimension(px),
    icon = resolveIcon(path);
  if ('glyph' in icon)
    return `<span class="cds-icon" aria-hidden="true" data-glyph="&#${cdsCodepoint(icon.glyph)};" style="flex:none;width:${dim};height:${dim};font-size:${dim};--cds-opsz:${px};--cds-wght:${cdsOpticalWeight(px)}"></span>`;
  return `<svg aria-hidden="true" data-file-type-icon="" viewBox="0 0 16 16" fill="none" style="flex:none;width:${dim};height:${dim};stroke:none">${svgBody(icon.svg)}</svg>`;
}

export function ClaudeFileIcon({
  path,
  size = 16,
}: {
  path: string;
  size?: number;
}): ReactElement {
  const px = sizeOf(size),
    dim = dimension(px),
    icon = resolveIcon(path);
  if ('glyph' in icon) {
    return (
      <span
        className="cds-icon"
        aria-hidden="true"
        data-glyph={String.fromCodePoint(cdsCodepoint(icon.glyph)!)}
        style={
          {
            flex: 'none',
            width: dim,
            height: dim,
            fontSize: dim,
            '--cds-opsz': px,
            '--cds-wght': cdsOpticalWeight(px),
          } as CSSProperties
        }
      />
    );
  }
  return (
    <svg
      aria-hidden="true"
      data-file-type-icon=""
      viewBox="0 0 16 16"
      fill="none"
      style={{flex: 'none', width: dim, height: dim, stroke: 'none'}}
      dangerouslySetInnerHTML={{__html: svgBody(icon.svg)}}
    />
  );
}
