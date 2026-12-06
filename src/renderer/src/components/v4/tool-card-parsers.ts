import {readWebFetchInput} from '../../../../shared/web-fetch-input.ts';
import {toolIdentifier} from './chat-tool-summary.ts';

export interface StructuredField {
  readonly key: string;
  readonly label: string;
  readonly value?: string;
  readonly isPath?: boolean;
  readonly isCode?: boolean;
  readonly children?: readonly StructuredField[];
}

export interface SkillToolView {
  readonly skillName: string;
  readonly slashName: string;
  readonly args?: string;
  readonly extraFields: readonly StructuredField[];
}

export interface LoadedToolRow {
  readonly name: string;
  readonly description?: string;
}

export interface ToolSearchView {
  readonly rows: readonly LoadedToolRow[];
  readonly summaryNames: string;
}

export interface WebSearchLink {
  readonly title: string;
  readonly url: string;
  readonly domain?: string;
}

export interface WebSearchView {
  readonly query: string;
  readonly allowedDomains: readonly string[];
  readonly blockedDomains: readonly string[];
  readonly links: readonly WebSearchLink[];
  readonly answer: string;
}

export interface WebFetchView {
  readonly url: string;
  readonly prompt?: string;
  readonly offset?: number;
  readonly redirectUrl?: string;
  readonly errorStatus?: string;
  readonly pageMarkdown: string;
  readonly isEmpty: boolean;
}

export interface GrepMatchLine {
  readonly lineNo?: number;
  readonly text: string;
  readonly isMatch: boolean;
}

export interface GrepFileGroup {
  readonly file: string;
  readonly lines: readonly GrepMatchLine[];
}

export interface GrepView {
  readonly pattern?: string;
  readonly path?: string;
  readonly glob?: string;
  readonly fileType?: string;
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly groups: readonly GrepFileGroup[];
}

export interface GlobView {
  readonly pattern?: string;
  readonly path?: string;
  readonly files: readonly string[];
}

const PATH_KEYS = new Set([
  'file_path',
  'filepath',
  'notebook_path',
  'path',
  'cwd',
  'worktree_path',
]);

const CODE_KEYS = new Set([
  'threadid',
  'thread_id',
  'sessionid',
  'session_id',
  'callid',
  'call_id',
  'commit',
  'branch',
  'pattern',
  'glob',
  'command',
  'url',
  'uri',
]);

export function humanizeFieldKey(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
}

export function buildStructuredFields(
  record: Readonly<Record<string, unknown>>,
  depth = 0,
): StructuredField[] {
  const rows: StructuredField[] = [];
  for (const [key, raw] of Object.entries(record)) {
    if (raw === null || raw === undefined) continue;
    const label = humanizeFieldKey(key);
    const lower = key.toLowerCase();
    if (
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      depth < 3 &&
      Object.keys(raw as Record<string, unknown>).length > 0
    ) {
      const children = buildStructuredFields(
        raw as Record<string, unknown>,
        depth + 1,
      );
      if (children.length > 0) {
        rows.push({key, label, children});
      }
      continue;
    }
    const value =
      typeof raw === 'string'
        ? raw.trim()
        : Array.isArray(raw)
          ? raw
              .map(v => (typeof v === 'string' ? v : JSON.stringify(v)))
              .filter(Boolean)
              .join(', ')
          : String(raw);
    if (!value) continue;
    rows.push({
      key,
      label,
      value,
      isPath: PATH_KEYS.has(lower),
      isCode: CODE_KEYS.has(lower),
    });
  }
  return rows;
}

export function parseJsonObjectFields(
  text: string | undefined,
): StructuredField[] | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const fields = buildStructuredFields(parsed as Record<string, unknown>);
    return fields.length > 0 ? fields : null;
  } catch {
    return null;
  }
}

export function parseSkillTool(
  name: string,
  input?: Readonly<Record<string, unknown>>,
  target?: string,
): SkillToolView | null {
  const id = toolIdentifier(name);
  if (id !== 'skill' && id !== 'run_skill') return null;
  const rawSkill =
    (typeof input?.skill === 'string' && input.skill.trim()) ||
    (typeof input?.name === 'string' && input.name.trim()) ||
    (typeof target === 'string' && target.trim()) ||
    name.replace(/^(?:skill|run_skill)\s*/i, '').trim();
  if (!rawSkill) return null;
  const cleanName = rawSkill.replace(/^\/+/, '');
  const args =
    typeof input?.args === 'string' && input.args.trim()
      ? input.args.trim()
      : typeof input?.arguments === 'string' && input.arguments.trim()
        ? input.arguments.trim()
        : undefined;
  const extraInput: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (k === 'skill' || k === 'name' || k === 'args' || k === 'arguments')
      continue;
    extraInput[k] = v;
  }
  return {
    skillName: cleanName,
    slashName: `/${cleanName}`,
    args,
    extraFields: buildStructuredFields(extraInput),
  };
}

function prettifyLoadedToolName(raw: string): string {
  const cleaned = raw
    .replace(/^select:/i, '')
    .replace(/^mcp__.*?__/i, '')
    .trim();
  if (!cleaned) return raw;
  if (cleaned.includes(' ')) return cleaned;
  const words = cleaned
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : cleaned;
}

export function parseToolSearchResult(
  name: string,
  input?: Readonly<Record<string, unknown>>,
  output?: string,
  target?: string,
): ToolSearchView | null {
  const id = toolIdentifier(name);
  if (id !== 'tool_search' && id !== 'toolsearch' && id !== 'load_tools') {
    return null;
  }
  const rows: LoadedToolRow[] = [];
  const seen = new Set<string>();
  const pushRow = (rawName: string, description?: string) => {
    const display = prettifyLoadedToolName(rawName);
    const key = display.toLowerCase();
    if (!display || seen.has(key)) return;
    seen.add(key);
    rows.push({name: display, description: description?.trim() || undefined});
  };

  if (output?.trim()) {
    const trimmed = output.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object'
            ? ((parsed as Record<string, unknown>).tools ??
              (parsed as Record<string, unknown>).loaded ??
              (parsed as Record<string, unknown>).names)
            : null;
        if (Array.isArray(list)) {
          for (const entry of list) {
            if (typeof entry === 'string') pushRow(entry);
            else if (entry && typeof entry === 'object') {
              const rec = entry as Record<string, unknown>;
              if (typeof rec.name === 'string') {
                pushRow(
                  rec.name,
                  typeof rec.description === 'string'
                    ? rec.description
                    : undefined,
                );
              }
            }
          }
        }
      } catch {
        // Fall through to line parsing.
      }
    }
    if (rows.length === 0) {
      for (const line of trimmed.split(/\r?\n/)) {
        const m = /^(?:[-*•]\s*)?([A-Za-z0-9_.:/-]+)(?:\s*[-–:]\s*(.+))?$/.exec(
          line.trim(),
        );
        if (m?.[1] && !/^(?:loaded|tools|name)$/i.test(m[1])) {
          pushRow(m[1], m[2]);
        }
      }
    }
  }

  if (rows.length === 0 && typeof input?.query === 'string') {
    const q = input.query.replace(/^select:/i, '').trim();
    for (const part of q.split(/[,\s]+/)) {
      if (part.trim()) pushRow(part.trim());
    }
  }
  if (rows.length === 0 && Array.isArray(input?.tools)) {
    for (const entry of input.tools) {
      if (typeof entry === 'string') pushRow(entry);
    }
  }
  if (rows.length === 0 && target?.trim()) {
    for (const part of target.split(',')) {
      if (part.trim()) pushRow(part.trim());
    }
  }

  const summaryNames = rows
    .slice(0, 3)
    .map(r => r.name)
    .join(', ');
  return {rows, summaryNames};
}

export function parseWebFetchOutcome(
  name: string,
  input?: Readonly<Record<string, unknown>>,
  output?: string,
  target?: string,
  isFailed = false,
): WebFetchView | null {
  const native = readWebFetchInput(name, input);
  const id = toolIdentifier(name);
  const isFetchTool =
    Boolean(native) ||
    id === 'webfetch' ||
    id === 'web_fetch' ||
    id === 'fetch';
  if (!isFetchTool) return null;

  const url =
    (native?.url ?? (typeof input?.url === 'string' && input.url.trim())) ||
    (typeof target === 'string' && /^https?:\/\//i.test(target.trim())
      ? target.trim()
      : '');
  if (!url) return null;

  const prompt =
    native?.prompt ??
    (typeof input?.prompt === 'string' && input.prompt.trim()
      ? input.prompt.trim()
      : undefined);
  const offset =
    typeof input?.offset === 'number' && input.offset > 0
      ? input.offset
      : undefined;

  const rawOut = (output ?? '').trim();
  const redirectMatch = /^ *Redirect URL \([^\n]*\): (https?:\/\/\S+)/m.exec(
    rawOut,
  );
  const redirectUrl = redirectMatch?.[1];
  const isEmpty = !rawOut || rawOut === '(WebFetch completed with no output)';
  const errorStatus =
    isFailed || redirectUrl
      ? rawOut
          .replace(/^ *Redirect URL \([^\n]*\): https?:\/\/\S+[^\n]*\n?/m, '')
          .trim() || 'Could not read page'
      : undefined;

  return {
    url,
    prompt,
    offset,
    redirectUrl,
    errorStatus,
    pageMarkdown: isEmpty || errorStatus ? '' : rawOut,
    isEmpty,
  };
}

function safeDomain(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

export function parseWebSearchResult(
  name: string,
  input?: Readonly<Record<string, unknown>>,
  output?: string,
  target?: string,
): WebSearchView | null {
  const id = toolIdentifier(name);
  if (id !== 'websearch' && id !== 'web_search' && id !== 'web_search_fast') {
    return null;
  }
  const query =
    (typeof input?.query === 'string' && input.query.trim()) ||
    target?.trim() ||
    '';
  const allowedDomains = Array.isArray(input?.allowed_domains)
    ? input.allowed_domains.filter((x): x is string => typeof x === 'string')
    : [];
  const blockedDomains = Array.isArray(input?.blocked_domains)
    ? input.blocked_domains.filter((x): x is string => typeof x === 'string')
    : [];

  const links: WebSearchLink[] = [];
  const answerLines: string[] = [];
  const raw = (output ?? '').trim();

  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? ((parsed as Record<string, unknown>).results ??
            (parsed as Record<string, unknown>).links)
          : null;
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            const url = typeof rec.url === 'string' ? rec.url : '';
            if (url) {
              links.push({
                title:
                  (typeof rec.title === 'string' && rec.title.trim()) || url,
                url,
                domain: safeDomain(url),
              });
            }
          }
        }
      }
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof (parsed as Record<string, unknown>).answer === 'string'
      ) {
        answerLines.push(String((parsed as Record<string, unknown>).answer));
      }
    } catch {
      // Fall through to markdown link parsing.
    }
  }

  if (links.length === 0 && raw) {
    const mdLinkRe = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
    for (const line of raw.split(/\r?\n/)) {
      const matches = [...line.matchAll(mdLinkRe)];
      if (matches.length === 1 && /^[-*•\d.\s]*\[/.test(line.trim())) {
        const [, title, url] = matches[0]!;
        links.push({title: title!, url: url!, domain: safeDomain(url!)});
      } else {
        answerLines.push(line);
      }
    }
  }

  return {
    query,
    allowedDomains,
    blockedDomains,
    links,
    answer: answerLines.join('\n').trim(),
  };
}

export function parseGrepOutput(
  name: string,
  input?: Readonly<Record<string, unknown>>,
  output?: string,
  target?: string,
): GrepView | null {
  const id = toolIdentifier(name);
  if (id !== 'grep' && id !== 'ripgrep' && id !== 'rg') return null;

  const pattern =
    (typeof input?.pattern === 'string' && input.pattern.trim()) ||
    target?.trim() ||
    undefined;
  const path =
    typeof input?.path === 'string' && input.path.trim()
      ? input.path.trim()
      : undefined;
  const glob =
    typeof input?.glob === 'string' && input.glob.trim()
      ? input.glob.trim()
      : undefined;
  const fileType =
    typeof input?.type === 'string' && input.type.trim()
      ? input.type.trim()
      : undefined;
  const ignoreCase = input?.['-i'] === true;
  const multiline = input?.multiline === true;

  const groups: GrepFileGroup[] = [];
  const byFile = new Map<string, GrepMatchLine[]>();
  const lines = (output ?? '')
    .split(/\r?\n/)
    .map(l => l.trimEnd())
    .filter(Boolean);

  for (const line of lines) {
    if (line === '--') continue;
    // Match `path:line:text` or `path-line-text`
    const fileLine = /^([^:\n]+?):(\d+)([:-])(.*)$/.exec(line);
    if (fileLine) {
      const file = fileLine[1]!;
      const lineNo = Number(fileLine[2]);
      const isMatch = fileLine[3] === ':';
      const text = fileLine[4] ?? '';
      let bucket = byFile.get(file);
      if (!bucket) {
        bucket = [];
        byFile.set(file, bucket);
        groups.push({file, lines: bucket});
      }
      bucket.push({lineNo, text, isMatch});
      continue;
    }
    // Single-file `line:text` when `path` was supplied
    const shortLine = /^(\d+)([:-])(.*)$/.exec(line);
    if (shortLine && path) {
      let bucket = byFile.get(path);
      if (!bucket) {
        bucket = [];
        byFile.set(path, bucket);
        groups.push({file: path, lines: bucket});
      }
      bucket.push({
        lineNo: Number(shortLine[1]),
        text: shortLine[3] ?? '',
        isMatch: shortLine[2] === ':',
      });
    }
  }

  return {pattern, path, glob, fileType, ignoreCase, multiline, groups};
}

export function parseGlobOutput(
  name: string,
  input?: Readonly<Record<string, unknown>>,
  output?: string,
  target?: string,
): GlobView | null {
  const id = toolIdentifier(name);
  if (id !== 'glob' && id !== 'ls' && id !== 'list_files') return null;
  const pattern =
    (typeof input?.pattern === 'string' && input.pattern.trim()) ||
    target?.trim() ||
    undefined;
  const path =
    typeof input?.path === 'string' && input.path.trim()
      ? input.path.trim()
      : undefined;
  const files = (output ?? '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  return {pattern, path, files};
}
