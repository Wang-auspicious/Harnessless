import type {ReactElement} from 'react';

export interface MarkdownFrontmatterField {
  readonly key: string;
  readonly value: string;
}

export interface ParsedMarkdownFrontmatter {
  readonly fields: readonly MarkdownFrontmatterField[];
  readonly body: string;
}

/**
 * Parse standard YAML frontmatter (`---\nkey: value\n---`) into ordered
 * key-value rows plus the remaining Markdown body. Supports quoted values,
 * inline arrays (`[]`, `[a, b]`), and indented YAML bullet lists.
 */
export function parseMarkdownFrontmatter(
  markdown: string,
): ParsedMarkdownFrontmatter {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return {fields: [], body: markdown};

  const fields: {key: string; value: string}[] = [];
  const rawLines = match[1]!.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]!;
    if (!line.trim() || line.trimStart().startsWith('#')) continue;

    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && fields.length > 0) {
      const item = listMatch[1]!.trim().replace(/^["']|["']$/g, '');
      if (item) {
        const last = fields[fields.length - 1]!;
        last.value =
          last.value && last.value !== '[]' ? `${last.value}, ${item}` : item;
      }
      continue;
    }

    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const rawVal = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (!key) continue;
    if (rawVal === 'none') continue;
    fields.push({key, value: rawVal || '—'});
  }

  return {
    fields,
    body: match[2]!.trimStart(),
  };
}

export interface MarkdownFrontmatterBlockProps {
  readonly fields: readonly MarkdownFrontmatterField[];
  readonly className?: string;
  readonly testId?: string;
}

/**
 * Borderless two-column YAML frontmatter property list matching the clean
 * document preview layout: muted left labels and crisp plain right values,
 * flowing directly into the Markdown heading without pill soup or table boxes.
 */
export function MarkdownFrontmatterBlock({
  fields,
  className = '',
  testId = 'md-frontmatter-properties',
}: MarkdownFrontmatterBlockProps): ReactElement | null {
  if (fields.length === 0) return null;
  return (
    <dl className={`md-fm-grid ${className}`.trim()} data-testid={testId}>
      {fields.map(field => (
        <div key={field.key} className="md-fm-row">
          <dt className="md-fm-key">{field.key}</dt>
          <dd className="md-fm-val">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}
