import {createHash} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import {
  browserFilePreview,
  directoryEntries,
  readWorkspaceImage,
} from '../daemon/workspace-browser.ts';
import {
  MAX_NATIVE_IMAGE_BYTES,
  nativeImageFromBytes,
} from '../providers/native-provider-images.ts';
import {isSafeRelativeFilePath} from '../spec-workflow/scoped-file-path.ts';

const maxLines = 256;
const maxTerms = 16;
const maxTermLength = 160;
const pageSize = 16000;

const filters = {
  lines: {
    type: 'array',
    items: {type: 'integer', minimum: 1},
    minItems: 1,
    maxItems: maxLines,
    description:
      'Read specific one-based line numbers together. Omit contains.',
  },
  contains: {
    type: 'array',
    items: {type: 'string', minLength: 1, maxLength: maxTermLength},
    minItems: 1,
    maxItems: maxTerms,
    description:
      'Return lines containing any of these literal strings. Long lines show excerpts around matches. Case sensitive. Omit lines.',
  },
};

type ReviewFilter = {lines?: number[]; contains?: string[]};

export function validReviewFilter(
  tool: string,
  args: Readonly<Record<string, unknown>>,
): args is Readonly<Record<string, unknown>> & ReviewFilter {
  const {lines, contains} = args;
  if (lines === undefined && contains === undefined) return true;
  if (tool !== 'review_read_file') return false;
  if (lines !== undefined)
    return (
      contains === undefined &&
      Array.isArray(lines) &&
      lines.length > 0 &&
      lines.length <= maxLines &&
      lines.every(n => Number.isSafeInteger(n) && n > 0)
    );
  return (
    Array.isArray(contains) &&
    contains.length > 0 &&
    contains.length <= maxTerms &&
    contains.every(
      term =>
        typeof term === 'string' &&
        term.trim() &&
        term.length <= maxTermLength &&
        !/[\r\n]/.test(term),
    )
  );
}

export const reviewFileTools = [
  {
    name: 'review_read_file',
    description:
      'Read numbered file lines in the review project. Use lines for known line numbers or contains for literal matches. Follow nextStart with the same filter.',
  },
  {
    name: 'review_list_directory',
    description:
      'List a page of files and subdirectories in the current review repository. Use . for the root.',
  },
].map(tool => ({
  type: 'function' as const,
  ...tool,
  inputSchema: {
    type: 'object',
    properties: {
      path: {type: 'string', description: 'Project-relative path.'},
      ...(tool.name === 'review_read_file' ? filters : {}),
      start: {
        type: 'integer',
        minimum: 1,
        description:
          'Omit for the first page. Use only the one-based nextStart returned by the previous page. Stop at end or null. Do not estimate offsets from byte counts.',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
}));

export const scopedReviewTools = [
  ...reviewFileTools,
  {
    type: 'function' as const,
    name: 'review_view_image',
    description:
      'Inspect a project PNG, JPEG, WebP or GIF image directly, including a screenshot. A saved image alone does not prove that a live interaction works.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {type: 'string', description: 'Project-relative image path.'},
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
];

export type ReviewContent =
  | {readonly type: 'inputText'; readonly text: string}
  | {readonly type: 'inputImage'; readonly imageUrl: string};

export async function readScopedReview(
  cwd: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<ReviewContent> {
  if (tool !== 'review_view_image') {
    return {type: 'inputText', text: await readReviewPage(cwd, tool, args)};
  }
  const path =
    typeof args.path === 'string'
      ? args.path.replaceAll('\\', '/').replace(/^\.\//, '')
      : '';
  if (
    !isSafeRelativeFilePath(path) ||
    Object.keys(args).some(k => k !== 'path')
  )
    throw new Error('Provide only a project-relative image path.');
  const {bytes, mime} = await readWorkspaceImage(
    {root: await realpath(cwd), singleLink: true},
    path,
    MAX_NATIVE_IMAGE_BYTES,
  );
  const image = nativeImageFromBytes(bytes, mime);
  if (!image) throw new Error('Unsupported image or format mismatch.');
  return {type: 'inputImage', imageUrl: image.url};
}

export function numberedPage(
  path: string,
  text: string,
  offset: number,
  filter: ReviewFilter,
): string {
  const selected = filter.lines && new Set(filter.lines);
  const rows: string[] = [];
  let remaining = pageSize;
  let cursor = 0;
  for (let line = 1; cursor < text.length; line++) {
    const begin = cursor;
    const newline = text.indexOf('\n', begin);
    cursor = newline < 0 ? text.length : newline + 1;
    if (cursor <= offset || (selected && !selected.has(line))) continue;
    let from = Math.max(begin, offset);
    if (filter.contains) {
      const row = text.slice(from, cursor);
      let match = -1;
      for (const term of filter.contains) {
        const index = row.indexOf(term);
        if (index >= 0 && (match < 0 || index < match)) match = index;
      }
      if (match < 0) continue;
      if (row.length > pageSize) {
        from += Math.max(0, match - Math.floor(pageSize / 2));
        if (/[\uDC00-\uDFFF]/.test(text.charAt(from))) from--;
      }
    }
    const prefix = line + ': ' + (filter.contains && from > begin ? '…' : '');
    if (rows.length === maxLines || cursor - from > remaining) {
      if (rows.length) {
        cursor = from;
        break;
      }
      cursor = from + remaining;
      if (
        /[\uD800-\uDBFF]/.test(text.charAt(cursor - 1)) ||
        text.slice(cursor - 1, cursor + 1) === '\r\n'
      )
        cursor--;
    }
    rows.push(prefix + text.slice(from, cursor).replace(/\r?\n$/, ''));
    remaining -= cursor - from;
    if (newline < 0 || cursor <= newline) break;
  }
  const next = cursor < text.length ? cursor + 1 : 'end';
  return [path + ' (nextStart: ' + next + ')', ...rows].join('\n');
}

export async function readReviewPage(
  cwd: string,
  tool: string,
  args: Record<string, unknown>,
  visible?: (path: string, directory: boolean) => boolean,
  target?:
    | {file: string; tree: string}
    | {file: string; archive: string; entries?: string[]; sha256?: string},
): Promise<string> {
  const path = args.path;
  const start = args.start ?? 1;
  if (
    typeof path !== 'string' ||
    !path.trim() ||
    typeof start !== 'number' ||
    !Number.isSafeInteger(start) ||
    start < 1
  )
    throw new Error('A project path and a positive start index are required.');
  if (!validReviewFilter(tool, args))
    throw new Error(
      `Use at most ${maxLines} positive line numbers or ${maxTerms} nonempty literal terms per file. Do not combine the filters.`,
    );
  const scope = {root: await realpath(cwd), singleLink: true};
  if (target && target.file !== path) throw Error('Review target changed.');
  const archive = target && 'archive' in target ? target : undefined;
  const integrated = target && 'tree' in target ? target : undefined;
  if (tool === 'review_list_directory') {
    if (archive) {
      if (!archive.entries) throw Error('Unregistered QA directory.');
      const entries = archive.entries;
      return JSON.stringify({
        entries: entries.slice(start - 1, start + 99),
        nextStart: start + 99 < entries.length ? start + 100 : null,
      });
    }
    const entries = (await directoryEntries(scope, path)).filter(
      e => !visible || visible(e.path, e.kind === 'directory'),
    );
    const page = entries
      .slice(start - 1, start + 99)
      .map(entry => entry.path + (entry.kind === 'directory' ? '/' : ''));
    return JSON.stringify({
      entries: page,
      nextStart: start + 99 < entries.length ? start + 100 : null,
    });
  }
  if (tool !== 'review_read_file')
    throw new Error('Unknown repository review tool.');
  if (integrated) {
    const {TaskGitCandidate} = await import('../git/task-git-candidate.ts');
    const {SandboxProcessRunner} =
      await import('../verification/sandbox/process-runner.ts');
    const {redactEvidence} =
      await import('../verification/testing/quality-findings.ts');
    const git = new TaskGitCandidate(new SandboxProcessRunner());
    const bytes = await git.readTreeFile(
      scope.root,
      integrated.tree,
      path,
      128_000,
    );
    return (
      'Integrated tree ' +
      integrated.tree +
      ' (verified output, not a pending proposal)\n' +
      numberedPage(
        path,
        redactEvidence(new TextDecoder('utf-8', {fatal: true}).decode(bytes)),
        start - 1,
        args,
      )
    );
  }
  const file = await browserFilePreview(scope, path);
  if (file.kind !== 'text')
    throw new Error(`Cannot review ${file.kind} file as text: ${path}`);
  if (archive) {
    if (
      createHash('sha256').update(file.content).digest('hex') !== archive.sha256
    )
      throw Error('Archived QA evidence changed.');
    const {redactEvidence} =
      await import('../verification/testing/quality-findings.ts');
    return numberedPage(
      file.path,
      redactEvidence(file.content),
      start - 1,
      args,
    );
  }
  return numberedPage(file.path, file.content, start - 1, args);
}
